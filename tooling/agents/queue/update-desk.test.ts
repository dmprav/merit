import { describe, expect, test } from "vite-plus/test";

import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import { formatStateComment, SKIPPED_LINE_PREFIX } from "../scout/state-comments.ts";
import { SCOUT_STATE_ISSUE_NUMBER } from "../scout/state-marker.ts";
import {
  NOW,
  HOUR,
  hoursAgo,
  commentAgo,
  agentText,
  fakeRepository,
  guarded,
  type FakeItem,
  type FakePull,
} from "./fixtures/repository.ts";
import { updateDesk } from "./update-desk.ts";

describe("updateDesk", () => {
  const DAY = 24 * HOUR;

  const daysAgo = (days: number) => new Date(NOW - days * DAY).toISOString();

  const STARTED = daysAgo(3);

  const marker = (startedAt: string) => `<!-- merit-desk: {"pilotStartedAt":"${startedAt}"} -->`;

  const desk = (number: number, body: string, extra: Partial<FakeItem> = {}): FakeItem => ({
    number,
    title: "Agent desk",
    body,
    labels: [AGENT_LABELS.desk],
    createdAt: daysAgo(5),
    ...extra,
  });

  const agentPr = (number: number, extra: Partial<FakeItem> = {}): FakeItem => ({
    number,
    title: `PR ${number}`,
    body: `Closes #${number - 100}`,
    isPullRequest: true,
    labels: [AGENT_LABELS.pr, AGENT_LABELS.read],
    createdAt: daysAgo(2),
    ...extra,
  });

  const mergedPr = (number: number, extra: Partial<FakeItem> = {}): FakeItem =>
    agentPr(number, { state: "closed", mergedAt: daysAgo(1), closedAt: daysAgo(1), ...extra });

  const passing = (id = 1) => ({
    checkRuns: [{ id, name: "verify", status: "completed", conclusion: "success" }],
  });

  const run = (
    items: FakeItem[],
    { apply = false, pulls = {} as Record<number, FakePull> } = {},
  ) => {
    const repository = fakeRepository(items, pulls);
    const report = updateDesk(repository.client, { apply, nowMs: NOW });
    return { ...repository, report };
  };

  const measure = (report: ReturnType<typeof run>["report"], id: string) =>
    report.measures.find((entry) => entry.id === id);

  test("says Nothing for every empty section", () => {
    const { report } = run([desk(5, marker(STARTED))]);

    expect(report.body.match(/^Nothing\.$/gm)).toHaveLength(4);
  });

  test("lists what needs the maintainer, with the latest escalation reason", () => {
    const { report } = run([
      desk(5, marker(STARTED)),
      agentPr(121, {
        labels: [AGENT_LABELS.pr, AGENT_LABELS.needsHuman],
        comments: [
          commentAgo(5, agentText("Escalating to human: first problem")),
          commentAgo(3, "Maintainer chat."),
          commentAgo(2, agentText("Escalating to human: CI is\nred")),
        ],
      }),
      { number: 30, title: "Design it", labels: [AGENT_LABELS.design] },
      { number: 31, title: "Propose it", labels: [AGENT_LABELS.proposed] },
      { number: 32, title: "Closed", state: "closed", labels: [AGENT_LABELS.design] },
      agentPr(122, { labels: [AGENT_LABELS.design] }),
    ]);

    expect(report.body).toContain(
      [
        "## Needs your answer",
        "",
        "- #30 Design it (design)",
        "- #31 Propose it (proposed)",
        "- #121 PR 121 (needs human: CI is red)",
      ].join("\n"),
    );
  });

  test("lists ready pull requests whose verify passed, without drafts or confirmed conflicts, split by review label", () => {
    const { report } = run(
      [
        desk(5, marker(STARTED)),
        agentPr(111, { labels: [AGENT_LABELS.pr, AGENT_LABELS.skim] }),
        agentPr(112, { labels: [AGENT_LABELS.pr, AGENT_LABELS.read] }),
        agentPr(113, { labels: [AGENT_LABELS.pr] }),
        agentPr(114, { labels: [AGENT_LABELS.pr, AGENT_LABELS.skim] }),
        agentPr(115, { labels: [AGENT_LABELS.pr, AGENT_LABELS.read, AGENT_LABELS.needsHuman] }),
        agentPr(116, { labels: [AGENT_LABELS.pr, AGENT_LABELS.read] }),
        agentPr(117, { labels: [AGENT_LABELS.pr, AGENT_LABELS.skim] }),
        agentPr(118, { labels: [AGENT_LABELS.pr, AGENT_LABELS.read] }),
        agentPr(119, { labels: [AGENT_LABELS.pr, AGENT_LABELS.skim] }),
      ],
      {
        pulls: {
          111: { headSha: "s111", ...passing() },
          112: { headSha: "s112", ...passing() },
          113: { headSha: "s113", ...passing() },
          114: {
            headSha: "s114",
            checkRuns: [{ id: 1, name: "verify", status: "completed", conclusion: "failure" }],
          },
          115: { headSha: "s115", ...passing() },
          116: {
            headSha: "s116",
            checkRuns: [{ id: 1, name: "verify", status: "in_progress", conclusion: null }],
          },
          117: { headSha: "s117", draft: true, ...passing() },
          118: { headSha: "s118", mergeable: false, ...passing() },
          119: { headSha: "s119", mergeable: true, ...passing() },
        },
      },
    );

    expect(report.readyToMerge).toEqual({
      skim: [
        { number: 111, title: "PR 111" },
        { number: 119, title: "PR 119" },
      ],
      read: [
        { number: 112, title: "PR 112" },
        { number: 113, title: "PR 113" },
      ],
    });
  });

  test("lists issues rejected in the last 14 days with their recorded reason", () => {
    const rejected = (number: number, closedDaysAgo: number, extra: Partial<FakeItem> = {}) => ({
      number,
      title: `Rejected ${number}`,
      state: "closed" as const,
      stateReason: "not_planned",
      closedAt: daysAgo(closedDaysAgo),
      labels: [AGENT_LABELS.wontfix],
      comments: [commentAgo(closedDaysAgo * 24, "Not worth it.")],
      ...extra,
    });

    const { report } = run([
      desk(5, marker(STARTED)),
      rejected(40, 2),
      rejected(41, 1),
      rejected(42, 15),
      rejected(43, 2, { stateReason: "completed" }),
    ]);

    expect(report.recentlyRejected).toEqual([
      { number: 41, title: "Rejected 41", detail: "Not worth it." },
      { number: 40, title: "Rejected 40", detail: "Not worth it." },
    ]);
  });

  test("keeps the pilot's start when it rewrites the desk, and writes nothing when the body is unchanged", () => {
    const first = run([desk(5, marker(STARTED))], { apply: true });

    expect(first.report).toMatchObject({
      pilotStartedAt: STARTED,
      desk: { number: 5, action: "update" },
    });
    expect(first.writes).toEqual([`body 5 ${first.report.body}`]);
    expect(first.report.body).toContain(marker(STARTED));

    const second = run([desk(5, first.report.body)], { apply: true });
    expect(second.report.desk).toEqual({ number: 5, action: "none" });
    expect(second.writes).toEqual([]);
  });

  test.each([
    { name: "missing", body: "Hand-written desk." },
    { name: "corrupt", body: "<!-- merit-desk: {not json} -->" },
    { name: "undated", body: '<!-- merit-desk: {"pilotStartedAt":"yesterday-ish"} -->' },
  ])("falls back to the issue's creation time for a $name marker", ({ body }) => {
    const { report } = run([desk(5, body, { createdAt: daysAgo(4) })], { apply: true });

    expect(report.pilotStartedAt).toBe(daysAgo(4));
    expect(report.body).toContain(marker(daysAgo(4)));
  });

  test("updates the lowest-numbered desk and reports the others", () => {
    const { report, writes } = run(
      [desk(9, marker(STARTED)), desk(5, marker(STARTED)), desk(7, marker(STARTED))],
      { apply: true },
    );

    expect(report.duplicates).toEqual([7, 9]);
    expect(writes).toEqual([`body 5 ${report.body}`]);
  });

  test("counts maintainer touches on agent pull requests opened since the pilot started", () => {
    const { report } = run(
      [
        desk(5, marker(STARTED)),
        // Untouched: only agent text, a bot, and an outside author.
        mergedPr(101, {
          labels: [AGENT_LABELS.pr, AGENT_LABELS.skim],
          comments: [
            commentAgo(20, agentText("Pushed a fix.")),
            commentAgo(20, "Coverage report", { isBot: true }),
            commentAgo(20, "Drive-by", { authorAssociation: "NONE" }),
          ],
        }),
        // Touched by a comment, two reviews, a review comment, and a comment on its issue.
        mergedPr(102, {
          labels: [AGENT_LABELS.pr, AGENT_LABELS.skim],
          comments: [commentAgo(20, "Please rename.")],
        }),
        mergedPr(103, { labels: [AGENT_LABELS.pr, AGENT_LABELS.read, AGENT_LABELS.badMerge] }),
        // Opened before the pilot started.
        mergedPr(104, { createdAt: daysAgo(4) }),
        agentPr(105),
        mergedPr(106, { mergedAt: null }),
        { number: 1, title: "Issue 1" },
        {
          number: 2,
          title: "Issue 2",
          comments: [
            commentAgo(60, "Before the PR."),
            commentAgo(2, "Context from the maintainer."),
          ],
        },
        { number: 3, title: "Issue 3" },
      ],
      {
        pulls: {
          102: {
            reviews: [
              { body: "", submittedAt: hoursAgo(10) },
              { body: "Rename this.", submittedAt: hoursAgo(9) },
              { body: "", state: "APPROVED", submittedAt: hoursAgo(8) },
              { body: "A bot's review.", isBot: true, submittedAt: hoursAgo(7) },
              { body: agentText("Reply."), submittedAt: hoursAgo(6) },
              { body: "Still pending.", submittedAt: null },
            ],
            reviewComments: [
              { body: "Nit.", createdAt: hoursAgo(5) },
              { body: "A bot's nit.", createdAt: hoursAgo(5), login: "coderabbitai[bot]" },
              { body: agentText("Done."), createdAt: hoursAgo(4) },
            ],
          },
        },
      },
    );

    expect(report.measures.map(({ id, value, result }) => ({ id, value, result }))).toEqual([
      { id: "yield", value: "75% (3 merged of 4 closed; 1 open)", result: "pass" },
      { id: "touches-skim", value: "2.5 (2 merged)", result: "fail" },
      { id: "touches-read", value: "0 (1 merged)", result: "pass" },
      { id: "substance", value: "60% (3 agent:read of 5 opened)", result: "pass" },
      { id: "bad-merges", value: "1 of 3 merged", result: "fail" },
      {
        id: "auto-merge-gate",
        value: "50% (1 of 2 merged agent:skim, untouched)",
        result: "not enough data",
      },
      { id: "net-production", value: "0 (3 merged)", result: "tracked" },
      { id: "test-ratio", value: "0 test lines, no production lines added", result: "tracked" },
      { id: "skipped-findings", value: "0", result: "tracked" },
    ]);
    expect(report.body).toContain("Pilot started");
    expect(report.body).toContain("day 4 of 7.");
    expect(report.body).not.toContain("auto-merge gate passed");
  });

  test.each([
    { untouched: 10, total: 10, passes: true },
    { untouched: 9, total: 10, passes: true },
    { untouched: 8, total: 10, passes: false },
    { untouched: 9, total: 9, passes: false },
  ])(
    "judges the auto-merge gate on $untouched untouched of $total merged skim PRs",
    ({ untouched, total, passes }) => {
      const skim = Array.from({ length: total }, (_, index) =>
        mergedPr(201 + index, {
          body: "",
          labels: [AGENT_LABELS.pr, AGENT_LABELS.skim],
          comments: index < untouched ? [] : [commentAgo(20, "Fix this.")],
        }),
      );
      const { report } = run([desk(5, marker(STARTED)), ...skim]);

      expect(measure(report, "auto-merge-gate")?.result).toBe(
        total < 10 ? "not enough data" : passes ? "pass" : "fail",
      );
      expect(report.body.includes("Tier 1 auto-merge gate passed: add the")).toBe(
        passes && total >= 10,
      );
    },
  );

  test.each([
    {
      name: "a bad merge",
      extra: { labels: [AGENT_LABELS.pr, AGENT_LABELS.skim, AGENT_LABELS.badMerge] },
      reason: "bad merge",
    },
    { name: "an unreadable skim PR", extra: { unreadable: true }, reason: "could not be read" },
  ])("withholds the auto-merge gate for $name among untouched skim PRs", ({ extra, reason }) => {
    const skimLabels = [AGENT_LABELS.pr, AGENT_LABELS.skim];
    const skim = Array.from({ length: 11 }, (_, index) =>
      mergedPr(201 + index, {
        body: "",
        labels: index === 0 && "labels" in extra ? extra.labels : skimLabels,
      }),
    );
    const { client } = fakeRepository([desk(5, marker(STARTED)), ...skim]);
    const reading = guarded({
      ...client,
      listReviews: (number) => {
        if ("unreadable" in extra && number === 201) {
          throw new Error("reviews are gone");
        }
        return client.listReviews(number);
      },
    });

    const report = updateDesk(reading, { apply: false, nowMs: NOW });

    expect(measure(report, "auto-merge-gate")).toMatchObject({ result: "fail" });
    expect(measure(report, "auto-merge-gate")?.value).toContain(reason);
    expect(report.gatePassed).toBe(false);
    expect(report.body).not.toContain("Tier 1 auto-merge gate passed");
  });

  test("lists an item it cannot read instead of failing the desk", () => {
    const { client } = fakeRepository([
      desk(5, marker(STARTED)),
      agentPr(121, { labels: [AGENT_LABELS.pr, AGENT_LABELS.needsHuman] }),
      { number: 30, title: "Design it", labels: [AGENT_LABELS.design] },
      mergedPr(101, { labels: [AGENT_LABELS.pr, AGENT_LABELS.skim] }),
      mergedPr(102, { labels: [AGENT_LABELS.pr, AGENT_LABELS.skim] }),
      { number: 2, title: "Fixed by 102", state: "closed" },
      agentPr(122),
      {
        number: 40,
        title: "Nope",
        labels: [AGENT_LABELS.wontfix],
        state: "closed",
        stateReason: "not_planned",
        closedAt: daysAgo(1),
      },
    ]);
    const failing = guarded({
      ...client,
      getPull: (number) => {
        if (number === 122) {
          throw new Error("pull is gone");
        }
        return client.getPull(number);
      },
      listIssueComments: (number) => {
        if (number === 40) {
          throw new Error("rejection comments are gone");
        }
        if (number === 121) {
          throw new Error("comments are gone");
        }
        return client.listIssueComments(number);
      },
      listReviews: (number) => {
        if (number === 101) {
          throw new Error("reviews are gone");
        }
        return client.listReviews(number);
      },
      listPullFileChanges: (number) => {
        if (number === 102) {
          throw new Error("files are gone");
        }
        return client.listPullFileChanges(number);
      },
    });

    const report = updateDesk(failing, { apply: false, nowMs: NOW });

    expect(report.body).toContain(
      "- #30 Design it (design)\n- #121 (could not read: comments are gone)",
    );
    expect(report.body).toContain("- #101 (could not read: reviews are gone)");
    expect(report.body).toContain("- #122 (could not read: pull is gone)");
    expect(report.body).toContain("- #40 (could not read: rejection comments are gone)");
    // A failed file listing only drops the PR's line counts; its touches still count.
    expect(report.unreadablePrs).toEqual([
      { number: 101, title: "PR 101", error: "reviews are gone" },
    ]);
    expect(report.body).not.toContain("#102 (could not read");
  });

  test("counts skipped findings only on the winning chain within the pilot window", () => {
    const link = (hours: number, parent: number | null, summary: string, extra = {}) =>
      commentAgo(
        hours,
        formatStateComment({ seq: 1, parent, state: {}, summary: `State.\n${summary}` }),
        extra,
      );

    const skipped = (text: string) => `${SKIPPED_LINE_PREFIX}${text}`;

    const before = link(24 * 10, null, skipped("before the pilot"));
    const inWindow = link(24 * 2, before.id, skipped("in window"));
    const raced = link(24 * 2, before.id, skipped("lost the race"));
    const child = link(24, inWindow.id, `${skipped("child one")}\n${skipped("child two")}`);
    const outsider = link(24, child.id, skipped("spoofed"), { authorAssociation: "NONE" });
    const { report } = run([
      desk(5, marker(STARTED)),
      {
        number: SCOUT_STATE_ISSUE_NUMBER,
        title: "Scout state",
        comments: [before, inWindow, raced, child, outsider],
      },
    ]);

    expect(measure(report, "skipped-findings")?.value).toBe("3");
  });

  test("fails when the desk itself cannot be listed or written", () => {
    const { client } = fakeRepository([desk(5, "old")]);

    expect(() =>
      updateDesk(
        guarded({
          ...client,
          listOpenIssues: () => {
            throw new Error("HTTP 502");
          },
        }),
        { apply: false, nowMs: NOW },
      ),
    ).toThrow("HTTP 502");
    expect(() =>
      updateDesk(
        guarded({
          ...client,
          updateIssueBody: () => {
            throw new Error("HTTP 403");
          },
        }),
        { apply: true, nowMs: NOW },
      ),
    ).toThrow("HTTP 403");
  });
});
