import { describe, expect, test, vi } from "vite-plus/test";

import { AGENT_LABELS, isAgentAuthored } from "../verification/agent-policy.ts";
import type { ChangedFile } from "../verification/verification-record.ts";
import type { GitHubRestClient } from "./github.ts";
import { runQueueCommand } from "./queue.ts";
import { parseQueueArgs } from "./queue/arguments.ts";
import { applyAutoMerge } from "./queue/auto-merge-apply.ts";
import { DISPATCH_TIMEOUT_HOURS } from "./queue/dispatch-state.ts";
import { takePr } from "./queue/dispatch.ts";
import {
  NOW,
  HOUR,
  hoursAgo,
  proposalBody,
  commentAgo,
  dispatchComment,
  agentText,
  fakeRepository,
  guarded,
  ready,
  type FakeItem,
} from "./queue/fixtures/repository.ts";
import { GITAR_APP_ID, GITAR_CHECK } from "./queue/review-findings.ts";
import type { DeskReport } from "./queue/update-desk.ts";

describe("runQueueCommand", () => {
  const deps = (client: GitHubRestClient, changedFiles: ChangedFile[] = []) => ({
    client,
    now: () => NOW,
    readFile: (path: string) => `Closes #130 (contents of ${path})`,
    changedFiles: (base: string, head: string) => {
      expect(base).toBe("main");
      // The diff is the branch open-pr publishes, not whatever is checked out.
      expect(head).toBe("b");
      return changedFiles;
    },
    warn: () => {},
  });

  test("prints ready issues as indented JSON, or why it is idle", () => {
    const { client } = fakeRepository([
      ready(12, { title: "Tidy", body: proposalBody(["docs/README.md"]) }),
      ready(13, { labels: [AGENT_LABELS.ready, AGENT_LABELS.design] }),
    ]);

    expect(runQueueCommand(parseQueueArgs(["ready"]), deps(client))).toBe(
      JSON.stringify(
        { status: "ready", issues: [{ number: 12, title: "Tidy", areas: ["docs"] }] },
        null,
        2,
      ),
    );
    expect(runQueueCommand(parseQueueArgs(["ready"]), deps(fakeRepository([]).client))).toBe(
      JSON.stringify({ status: "idle", reason: "nothing_dispatchable" }, null, 2),
    );
  });

  test("prints a pull request's current takeover as its dispatchedAt, as take-pr recorded it", () => {
    const { client } = fakeRepository([
      {
        number: 121,
        body: "Closes #21",
        isPullRequest: true,
        labels: [AGENT_LABELS.pr],
        comments: [dispatchComment(DISPATCH_TIMEOUT_HOURS + 1)],
      },
    ]);
    const dispatchedAt = new Date(NOW).toISOString();

    expect(takePr(client, 121, NOW, { token: "t" })).toEqual({
      status: "taken",
      number: 121,
      dispatchedAt,
    });
    const read: unknown = JSON.parse(
      runQueueCommand(parseQueueArgs(["issue", "121"]), deps(client)),
    );
    expect(read).toMatchObject({ number: 121, dispatchedAt });
  });

  test("takes the issues it is given and prints one JSON line", () => {
    const { client, writes } = fakeRepository([
      ready(12),
      ready(13, { labels: [AGENT_LABELS.ready, AGENT_LABELS.inProgress] }),
    ]);

    expect(runQueueCommand(parseQueueArgs(["take", "12", "13"]), deps(client))).toBe(
      '{"dispatchedAt":"2026-11-28T12:00:00.000Z","taken":[12],"skipped":[{"number":13,"reason":"not dispatchable"}],"failed":[]}',
    );
    expect(writes).toEqual([
      expect.stringMatching(
        /^comment 12 Dispatched[\s\S]*merit-dispatch: \{"takenAt":"2026-11-28T12:00:00.000Z","token":"[0-9a-f-]{36}"\}/,
      ),
      "label 12 agent:in-progress",
    ]);
  });

  test("sweeps as a dry run unless told to apply", () => {
    const { client, writes } = fakeRepository([
      {
        number: 11,
        labels: [AGENT_LABELS.inProgress],
        comments: [dispatchComment(DISPATCH_TIMEOUT_HOURS + 1)],
      },
    ]);

    const dryRun: unknown = JSON.parse(runQueueCommand(parseQueueArgs(["sweep"]), deps(client)));
    expect(dryRun).toMatchObject({ applied: false, released: [{ number: 11 }] });
    expect(writes).toEqual([]);

    runQueueCommand(parseQueueArgs(["sweep", "--apply"]), deps(client));
    expect(writes).toEqual(["unlabel 11 agent:in-progress"]);
  });

  test("lists stale pull requests without changing anything", () => {
    const { client, writes } = fakeRepository(
      [{ number: 121, body: "Closes #21", isPullRequest: true, labels: [AGENT_LABELS.pr] }],
      {
        121: {
          headSha: "aaaaaaa1",
          committedAt: hoursAgo(DISPATCH_TIMEOUT_HOURS + 9),
          reviews: [
            { body: "Please change this.", submittedAt: hoursAgo(DISPATCH_TIMEOUT_HOURS + 2) },
          ],
        },
      },
    );

    const output: unknown = JSON.parse(runQueueCommand(parseQueueArgs(["stale"]), deps(client)));

    expect(output).toEqual({
      prs: [
        {
          number: 121,
          headRefName: "claude/issue-121",
          issueNumber: 21,
          reason: "review or comment unanswered by the session",
        },
      ],
    });
    expect(writes).toEqual([]);
  });

  test("check hands each takeover the dispatchedAt its own marker carries, under a moving clock", () => {
    const { client, writes } = fakeRepository(
      [{ number: 121, body: "Closes #21", isPullRequest: true, labels: [AGENT_LABELS.pr] }],
      {
        121: {
          headSha: "aaaaaaa1",
          committedAt: hoursAgo(DISPATCH_TIMEOUT_HOURS + 9),
          reviews: [
            { body: "Please change this.", submittedAt: hoursAgo(DISPATCH_TIMEOUT_HOURS + 2) },
          ],
        },
      },
    );
    let tick = 0;
    const output = JSON.parse(
      runQueueCommand(parseQueueArgs(["check", "--apply"]), {
        ...deps(client),
        now: () => NOW + 60_000 * tick++,
      }),
    ) as { sessions: Array<{ prompt: string }> };

    const marker = writes.find((write) => write.startsWith("comment 121 "));
    const dispatchedAt = /dispatched at (\S+)$/.exec(output.sessions[0]?.prompt ?? "")?.[1];
    expect(dispatchedAt).toBeDefined();
    expect(marker).toContain(dispatchedAt);
  });

  test("a delayed check cannot take over after another check took and answered the same PR", () => {
    const { client, writes } = fakeRepository(
      [
        {
          number: 121,
          isPullRequest: true,
          labels: [AGENT_LABELS.pr],
          comments: [
            dispatchComment(4),
            commentAgo(3.5, agentText("Fixed and clean.")),
            commentAgo(3, "One more thing: please rename this."),
          ],
        },
      ],
      { 121: { committedAt: hoursAgo(16) } },
    );
    const delayed = guarded({
      ...client,
      listCommitChecks: vi.fn(client.listCommitChecks).mockImplementationOnce((sha) => {
        // This check already read the comments when the rival takes over and answers.
        expect(takePr(client, 121, NOW - 1_000, { token: "rival" }).status).toBe("taken");
        client.postIssueComment(121, agentText("Renamed."));
        return client.listCommitChecks(sha);
      }),
    });

    const output: unknown = JSON.parse(
      runQueueCommand(parseQueueArgs(["check", "--apply"]), deps(delayed)),
    );

    expect(output).toMatchObject({ sessions: [] });
    expect(writes.filter((write) => write.startsWith("comment 121 "))).toHaveLength(2);
  });

  describe("auto-merge step", () => {
    const DAY = 24 * HOUR;

    const checks = (names: string[]) =>
      names.map((name, index) => ({
        id: index + 1,
        name,
        status: "completed",
        conclusion: "success",
        completedAt: hoursAgo(4),
        startedAt: hoursAgo(5),
        appId: name === GITAR_CHECK ? GITAR_APP_ID : 15368,
      }));

    const ALL_CHECKS = ["verify", "agent-policy", GITAR_CHECK];
    const FAILED_MAIN_VERIFY = checks(["verify"]).map((run) => ({
      ...run,
      conclusion: "failure",
    }));

    const skimPr = (number: number): FakeItem => ({
      number,
      isPullRequest: true,
      labels: [AGENT_LABELS.pr, AGENT_LABELS.skim],
      createdAt: new Date(NOW - 2 * DAY).toISOString(),
      // The session reported after the head commit.
      comments: [
        commentAgo(
          4,
          "<summary><b>Code Review</b> <kbd>✅ Approved</kbd> <kbd>🟢 Low risk</kbd></summary>",
          {
            isBot: true,
            authorLogin: "gitar-bot[bot]",
            updatedAt: hoursAgo(4),
          },
        ),
        commentAgo(3, agentText("Ready for review.")),
      ],
    });

    const merged = (number: number): FakeItem => ({
      ...skimPr(number),
      state: "closed",
      mergedAt: new Date(NOW - DAY).toISOString(),
      closedAt: new Date(NOW - DAY).toISOString(),
    });

    const deskIssue = (labels: string[]): FakeItem => ({
      number: 5,
      title: "Agent desk",
      body: `<!-- merit-desk: {"pilotStartedAt":"${new Date(NOW - 3 * DAY).toISOString()}"} -->`,
      labels: [AGENT_LABELS.desk, ...labels],
      createdAt: new Date(NOW - 5 * DAY).toISOString(),
    });

    /** #301 qualifies, #302 qualifies and has auto-merge on, #303 lacks Gitar and has it on. */
    const check = ({
      deskLabels,
      mergedSkim,
      apply = true,
      failReviews = false,
      failPull = null,
      prNumber,
      mergeOnly = false,
      mainChecks = checks(["verify"]),
    }: {
      deskLabels: string[];
      mergedSkim: number;
      apply?: boolean;
      /** Makes every review read fail, as GitHub sometimes does. */
      failReviews?: boolean;
      /** Makes the pull request read of this number fail. */
      failPull?: number | null;
      prNumber?: number;
      mergeOnly?: boolean;
      mainChecks?: ReturnType<GitHubRestClient["listCommitChecks"]>["checkRuns"];
    }) => {
      const { client, writes } = fakeRepository(
        [
          deskIssue(deskLabels),
          ...Array.from({ length: mergedSkim }, (_, index) => merged(201 + index)),
          skimPr(301),
          skimPr(302),
          skimPr(303),
        ],
        {
          301: {
            headSha: "sha301",
            committedAt: hoursAgo(5),
            checkRuns: checks(ALL_CHECKS),
            files: ["docs/guide.md"],
          },
          302: {
            headSha: "sha302",
            committedAt: hoursAgo(5),
            checkRuns: checks(ALL_CHECKS),
            files: ["docs/guide.md"],
            autoMerge: true,
          },
          303: {
            headSha: "sha303",
            committedAt: hoursAgo(5),
            checkRuns: checks(["verify", "agent-policy"]),
            files: ["docs/guide.md"],
            autoMerge: true,
          },
        },
      );
      const getPull = client.getPull;
      client.getPull = (number) => {
        if (number === failPull) {
          throw new Error("GitHub is down");
        }
        return getPull(number);
      };
      const listReviews = client.listReviews;
      client.listReviews = (number) => {
        if (failReviews && number > 300) {
          throw new Error("GitHub is down");
        }
        return listReviews(number);
      };
      const listCommitChecks = client.listCommitChecks;
      client.listCommitChecks = (ref) =>
        ref === "main" ? { checkRuns: mainChecks, statuses: [] } : listCommitChecks(ref);
      const command = prNumber === undefined && !mergeOnly ? ["check"] : ["auto-merge"];
      if (prNumber !== undefined) {
        command.push("--pr", String(prNumber));
      }
      if (mergeOnly) {
        command.push("--merge-only");
      }
      const { notes } = JSON.parse(
        runQueueCommand(parseQueueArgs([...command, ...(apply ? ["--apply"] : [])]), {
          client,
          now: () => NOW,
          readFile: () => "",
          changedFiles: () => [],
          warn: () => {},
        }),
      ) as { notes: string[] };
      return {
        notes: notes.filter((note) => note.startsWith("auto-merge")),
        writes: writes.filter((write) => write.startsWith("auto-merge")),
      };
    };

    test("without the desk label, turns nothing on and turns every agent pull request off", () => {
      expect(check({ deskLabels: [], mergedSkim: 10 })).toEqual({
        notes: [
          "auto-merge off #302: the desk issue does not carry agent:auto-merge",
          "auto-merge off #303: the desk issue does not carry agent:auto-merge",
          "auto-merge not applied to 1 qualifying pull request(s): the desk issue does not carry agent:auto-merge.",
        ],
        writes: ["auto-merge off 302", "auto-merge off 303"],
      });
    });

    test("with the label but the gate not passed, holds back and says so", () => {
      expect(check({ deskLabels: [AGENT_LABELS.autoMerge], mergedSkim: 3 })).toEqual({
        notes: [
          "auto-merge off #302: the Tier 1 gate has not passed",
          "auto-merge off #303: the Tier 1 gate has not passed",
          "auto-merge not applied to 1 qualifying pull request(s): the Tier 1 gate has not passed.",
        ],
        writes: ["auto-merge off 302", "auto-merge off 303"],
      });
    });

    const dispatcherMergeOptions = { deskLabels: [AGENT_LABELS.autoMerge], mergedSkim: 10 };
    const dispatcherMergeResult = {
      notes: [
        "auto-merge merged #301 at sha301",
        "auto-merge merged #302 at sha302",
        "auto-merge off #303: Gitar did not pass on the head commit",
      ],
      writes: [
        "auto-merge squash 301 sha301",
        "auto-merge squash 302 sha302",
        "auto-merge off 303",
      ],
    };

    test("with the label and the gate passed, merges the evaluated heads and turns off ineligible native auto-merge", () => {
      expect(check(dispatcherMergeOptions)).toEqual(dispatcherMergeResult);
    });

    test("scopes the apply to the selected pull request and its evaluated head", () => {
      expect(
        check({ deskLabels: [AGENT_LABELS.autoMerge], mergedSkim: 10, prNumber: 301 }),
      ).toEqual({
        notes: ["auto-merge merged #301 at sha301"],
        writes: ["auto-merge squash 301 sha301"],
      });
    });

    test("reports a selected pull request's blocker without cancelling native auto-merge", () => {
      expect(
        check({ deskLabels: [AGENT_LABELS.autoMerge], mergedSkim: 10, prNumber: 303 }),
      ).toEqual({
        notes: ["auto-merge held #303: Gitar did not pass on the head commit"],
        writes: [],
      });
    });

    test("the hosted runner only sends squash-merge writes", () => {
      expect(
        check({ deskLabels: [AGENT_LABELS.autoMerge], mergedSkim: 10, mergeOnly: true }),
      ).toEqual({
        notes: ["auto-merge merged #301 at sha301", "auto-merge merged #302 at sha302"],
        writes: ["auto-merge squash 301 sha301", "auto-merge squash 302 sha302"],
      });
    });

    test("the hosted runner holds otherwise eligible pull requests while main is red", () => {
      expect(
        check({
          deskLabels: [AGENT_LABELS.autoMerge],
          mergedSkim: 10,
          mergeOnly: true,
          mainChecks: FAILED_MAIN_VERIFY,
        }),
      ).toEqual({
        notes: [
          "auto-merge held #301: verify failed on main",
          "auto-merge held #302: verify failed on main",
        ],
        writes: [],
      });
    });

    const dispatcherHoldNotes = [
      "auto-merge held #301: verify failed on main",
      "auto-merge held #302: verify failed on main",
      "auto-merge off #303: Gitar did not pass on the head commit",
    ];

    test("the maintenance check holds eligible merges on red main and allows them on pending main", () => {
      expect(check({ ...dispatcherMergeOptions, mainChecks: FAILED_MAIN_VERIFY })).toEqual({
        notes: dispatcherHoldNotes,
        writes: ["auto-merge off 303"],
      });

      const pendingMainVerify = FAILED_MAIN_VERIFY.map((run) => ({
        ...run,
        status: "in_progress",
        conclusion: null,
        completedAt: null,
      }));
      expect(check({ ...dispatcherMergeOptions, mainChecks: pendingMainVerify })).toEqual(
        dispatcherMergeResult,
      );
    });

    test("the maintenance preview reports holds on red main without writing", () => {
      expect(
        check({ ...dispatcherMergeOptions, apply: false, mainChecks: FAILED_MAIN_VERIFY }),
      ).toEqual({ notes: dispatcherHoldNotes, writes: [] });
    });

    test("turns auto-merge off when it cannot read whether a pull request still qualifies", () => {
      expect(
        check({ deskLabels: [AGENT_LABELS.autoMerge], mergedSkim: 10, failReviews: true }),
      ).toEqual({
        notes: [
          "auto-merge #301 failed: GitHub is down",
          "auto-merge off #302: its eligibility could not be read (GitHub is down)",
          "auto-merge off #303: its eligibility could not be read (GitHub is down)",
        ],
        writes: ["auto-merge off 302", "auto-merge off 303"],
      });
    });

    test("turns auto-merge off for a pull request it cannot read, and carries on", () => {
      expect(
        check({ deskLabels: [AGENT_LABELS.autoMerge], mergedSkim: 10, failPull: 302 }),
      ).toEqual({
        notes: [
          "auto-merge merged #301 at sha301",
          "auto-merge #302 failed: GitHub is down",
          "auto-merge off #303: Gitar did not pass on the head commit",
        ],
        writes: ["auto-merge squash 301 sha301", "auto-merge off 302", "auto-merge off 303"],
      });
    });

    test("writes nothing for a pull request it cannot read without apply", () => {
      const dry = check({
        deskLabels: [AGENT_LABELS.autoMerge],
        mergedSkim: 10,
        apply: false,
        failPull: 302,
      });
      expect(dry.notes).toContain("auto-merge #302 failed: GitHub is down");
      expect(dry.writes).toEqual([]);
    });

    test("notes a failed turn-off of a pull request it cannot read", () => {
      const { client } = fakeRepository([deskIssue([AGENT_LABELS.autoMerge]), skimPr(301)], {
        301: { headSha: "sha301" },
      });
      client.getPull = () => {
        throw new Error("GitHub is down");
      };
      client.disableAutoMerge = () => {
        throw new Error("forbidden");
      };
      expect(applyAutoMerge(client, { apply: true, blockedBy: null })).toEqual([
        "auto-merge #301 failed: GitHub is down",
        "auto-merge #301 could not be turned off: forbidden",
      ]);
    });

    test("holds a pull request until its session reports on the head commit", () => {
      const { client, writes } = fakeRepository([skimPr(301)], {
        301: {
          headSha: "sha301",
          committedAt: hoursAgo(2),
          checkRuns: checks(ALL_CHECKS),
          files: ["docs/guide.md"],
        },
      });
      expect(applyAutoMerge(client, { apply: true, blockedBy: null })).toEqual([]);
      expect(writes).toEqual([]);
    });

    test("without apply, reports the same changes and writes nothing", () => {
      const dry = check({ deskLabels: [AGENT_LABELS.autoMerge], mergedSkim: 10, apply: false });
      expect(dry.notes).toContain("auto-merge would merge #301 at sha301");
      expect(dry.writes).toEqual([]);
    });

    test("the standalone check validates Gitar's App and only merges into main", () => {
      const { client, writes } = fakeRepository(
        [
          deskIssue([AGENT_LABELS.autoMerge]),
          ...Array.from({ length: 10 }, (_, index) => merged(201 + index)),
          skimPr(301),
          skimPr(302),
          skimPr(303),
        ],
        {
          301: {
            headSha: "sha301",
            committedAt: hoursAgo(5),
            checkRuns: checks(ALL_CHECKS),
            files: ["docs/guide.md"],
          },
          302: {
            headSha: "sha302",
            committedAt: hoursAgo(5),
            checkRuns: checks(ALL_CHECKS),
            files: ["docs/guide.md"],
            baseRefName: "another-branch",
          },
          303: {
            headSha: "sha303",
            committedAt: hoursAgo(5),
            checkRuns: checks(ALL_CHECKS).map((run) => ({ ...run, appId: 15368 })),
            files: ["docs/guide.md"],
          },
        },
      );
      expect(
        JSON.parse(runQueueCommand(parseQueueArgs(["auto-merge", "--apply"]), deps(client))),
      ).toEqual({ notes: ["auto-merge merged #301 at sha301"] });
      expect(writes).toEqual(["auto-merge squash 301 sha301"]);
    });
  });

  test("escalates by labeling and commenting, printing one JSON line", () => {
    const { client, writes } = fakeRepository([ready(221)]);

    expect(
      runQueueCommand(parseQueueArgs(["escalate", "221", "--reason", "CI is red"]), deps(client)),
    ).toBe('{"status":"escalated","number":221}');
    expect(writes).toEqual([
      "label 221 agent:needs-human",
      `comment 221 ${agentText("Escalating to human: CI is red")}`,
    ]);
  });

  test("opens a pull request with the body read from --body-file and labels it from the diff against the base", () => {
    const calls: string[] = [];
    const { client: issues } = fakeRepository([
      ready(130, {
        labels: [AGENT_LABELS.ready, AGENT_LABELS.inProgress],
        comments: [dispatchComment(1)],
      }),
    ]);
    const client = guarded({
      getIssue: issues.getIssue,
      listIssueComments: issues.listIssueComments,
      findOpenPull: () => null,
      createPull: (pull) => {
        calls.push(`create ${pull.body}`);
        return { number: 301, url: "https://github.com/pr/301", headRefName: pull.head };
      },
      addLabels: (number, labels) => {
        calls.push(`label ${number} ${labels.join(",")}`);
      },
    });

    expect(
      runQueueCommand(
        parseQueueArgs([
          "open-pr",
          "--title",
          "T",
          "--head",
          "b",
          "--body-file",
          "pr.md",
          "--dispatched-at",
          hoursAgo(1),
        ]),
        deps(client, [{ status: "modified", path: "tooling/agents/README.md" }]),
      ),
    ).toBe(
      '{"status":"created","number":301,"url":"https://github.com/pr/301","headRefName":"b","reviewLabel":"agent:read"}',
    );
    expect(calls).toEqual([
      "create Closes #130 (contents of pr.md)",
      "label 301 agent:pr,agent:read",
      "label 130 agent:in-progress",
    ]);
  });

  test("prints the issue command's document indented for agents to read", () => {
    const { client } = fakeRepository([ready(130, { title: "T", body: "B" })]);

    expect(runQueueCommand(parseQueueArgs(["issue", "130"]), deps(client))).toBe(
      JSON.stringify(
        {
          number: 130,
          state: "OPEN",
          title: "T",
          body: "B",
          labels: ["agent:ready"],
          comments: [],
          dispatchedAt: null,
        },
        null,
        2,
      ),
    );
  });
});

describe("updateDesk", () => {
  const marker = (startedAt: string) => `<!-- merit-desk: {"pilotStartedAt":"${startedAt}"} -->`;

  const run = (items: FakeItem[], { apply = false } = {}) => {
    const repository = fakeRepository(items);
    const report = JSON.parse(
      runQueueCommand(parseQueueArgs(["desk", ...(apply ? ["--apply"] : [])]), {
        client: repository.client,
        now: () => NOW,
        readFile: () => "",
        changedFiles: () => [],
        warn: () => {},
      }),
    ) as DeskReport;
    return { ...repository, report };
  };

  test("reports a new desk without writing, then creates it with the pilot's start and a pin note", () => {
    const dry = run([]);

    expect(dry.report).toMatchObject({
      applied: false,
      pilotStartedAt: new Date(NOW).toISOString(),
      desk: { number: null, action: "create" },
    });
    expect(dry.report).not.toHaveProperty("pin");
    expect(dry.writes).toEqual([]);

    const applied = run([], { apply: true });
    expect(applied.report).toMatchObject({
      desk: { number: 1, action: "create" },
      pin: "pin this issue once in the GitHub UI",
    });
    expect(applied.writes).toEqual([`create Agent desk [agent:desk] ${applied.report.body}`]);
    expect(applied.report.body).toContain(marker(new Date(NOW).toISOString()));
    expect(isAgentAuthored(applied.report.body)).toBe(true);
  });
});
