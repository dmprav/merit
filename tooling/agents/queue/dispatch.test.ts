import { describe, expect, test } from "vite-plus/test";

import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import type { IssueComment } from "../github.ts";
import {
  areasOfIssue,
  DISPATCH_TIMEOUT_HOURS,
  formatDispatchComment,
  MAX_OPEN_AGENT_PRS,
  readIssue,
} from "./dispatch-state.ts";
import { isDispatchable, selectDispatchableIssues, takeIssues, takePr } from "./dispatch.ts";
import {
  NOW,
  HOUR,
  proposalBody,
  agentText,
  commentAgo,
  dispatchComment,
  fakeRepository,
  guarded,
  hoursAgo,
  ready,
  type FakeItem,
} from "./fixtures/repository.ts";
import { findStalePrs } from "./stale.ts";

type Item = Parameters<typeof selectDispatchableIssues>[0]["ready"][number];

const item = (number: number, overrides: Partial<Item> = {}): Item => ({
  number,
  title: `Issue ${number}`,
  body: "",
  labels: [AGENT_LABELS.ready],
  ...overrides,
});

const select = ({
  ready = [] as Item[],
  inProgress = [] as Item[],
  openPrs = [] as Item[],
  allOpenPrs = undefined as Item[] | undefined,
  files = {} as Record<number, string[] | null>,
}) =>
  selectDispatchableIssues({
    ready,
    inProgress,
    openPrs,
    ...(allOpenPrs ? { allOpenPrs } : {}),
    filesOfPr: (number) => (number in files ? (files[number] ?? null) : []),
  });

const issueNumbers = (report: ReturnType<typeof select>) =>
  report.status === "ready" ? report.issues.map((issue) => issue.number) : report.status;

describe("dispatchable issues", () => {
  test("lists open agent:ready issues oldest first, with the areas their marker names", () => {
    const report = select({
      ready: [
        item(40, { body: proposalBody(["tooling/agents/queue.ts", "docs/guides/testing.md"]) }),
        item(12),
      ],
    });

    expect(report).toEqual({
      status: "ready",
      issues: [
        { number: 12, title: "Issue 12", areas: [] },
        { number: 40, title: "Issue 40", areas: ["docs", "tooling/agents"] },
      ],
    });
  });

  test.each([
    AGENT_LABELS.inProgress,
    AGENT_LABELS.needsHuman,
    AGENT_LABELS.design,
    AGENT_LABELS.proposed,
    AGENT_LABELS.wontfix,
  ])("never lists an issue labeled %s", (label) => {
    expect(
      select({ ready: [item(1, { labels: [AGENT_LABELS.ready, label] }), item(2)] }),
    ).toMatchObject({ issues: [{ number: 2 }] });
    expect(select({ ready: [item(1, { labels: [AGENT_LABELS.ready, label] })] })).toEqual({
      status: "idle",
      reason: "nothing_dispatchable",
    });
  });

  test("skips an issue any open PR closes, labeled agent:pr or not", () => {
    const unlabeled = item(60, { body: "Closes #1", labels: [] });

    expect(select({ ready: [item(1), item(2)], allOpenPrs: [unlabeled] })).toMatchObject({
      issues: [{ number: 2 }],
    });
    expect(select({ ready: [item(1)], openPrs: [item(61, { body: "Fixes #1" })] })).toEqual({
      status: "idle",
      reason: "nothing_dispatchable",
    });
  });

  test("does not list an issue that is not labeled agent:ready", () => {
    expect(select({ ready: [item(1, { labels: ["type:maintenance"] })] })).toEqual({
      status: "idle",
      reason: "nothing_dispatchable",
    });
  });

  test("accepts an issue without a proposal marker and treats it as having no areas", () => {
    expect(areasOfIssue("A maintainer wrote this.")).toEqual([]);
    expect(
      select({
        ready: [item(7, { body: "A maintainer wrote this." })],
        inProgress: [item(8, { body: proposalBody(["tooling/agents/queue.ts"]) })],
        openPrs: [item(9, { body: "Closes #8" })],
        files: { 9: ["tooling/agents/queue.ts"] },
      }),
    ).toMatchObject({ status: "ready", issues: [{ number: 7 }] });
  });

  describe("conflict limit", () => {
    const readyInQueue = item(10, { body: proposalBody(["tooling/agents/queue.ts"]) });

    test("waits while an open agent PR changes any file in one of its areas", () => {
      expect(
        select({
          ready: [readyInQueue],
          openPrs: [item(50, { body: "Closes #3" })],
          files: { 50: ["docs/README.md", "tooling/agents/proposal.ts"] },
        }),
      ).toEqual({ status: "idle", reason: "nothing_dispatchable" });
    });

    test("lists the issue when open agent PRs change only other areas", () => {
      expect(
        issueNumbers(
          select({
            ready: [readyInQueue],
            openPrs: [item(50, { body: "Closes #3" })],
            files: { 50: ["tooling/verification/lint.ts", "app/src/main.ts"] },
          }),
        ),
      ).toEqual([10]);
    });

    test("waits while another in-progress issue is in the same area", () => {
      expect(
        select({
          ready: [readyInQueue],
          inProgress: [item(3, { body: proposalBody(["tooling/agents/github.ts"]) })],
        }),
      ).toEqual({ status: "idle", reason: "nothing_dispatchable" });
      expect(
        issueNumbers(
          select({
            ready: [readyInQueue],
            inProgress: [item(3, { body: proposalBody(["docs/README.md"]) })],
          }),
        ),
      ).toEqual([10]);
    });

    test("holds every issue that names an area while an open agent PR's files are unknown", () => {
      expect(
        issueNumbers(
          select({
            ready: [readyInQueue, item(11, { body: proposalBody(["docs/README.md"]) }), item(12)],
            openPrs: [item(50, { body: "Closes #3" })],
            files: { 50: null },
          }),
        ),
      ).toEqual([12]);
    });

    test("lists only the oldest of two ready issues in the same area", () => {
      expect(
        issueNumbers(
          select({
            ready: [
              item(30, { body: proposalBody(["tooling/agents/a.ts"]) }),
              item(20, { body: proposalBody(["tooling/agents/b.ts"]) }),
              item(25, { body: proposalBody(["docs/README.md"]) }),
            ],
          }),
        ),
      ).toEqual([20, 25]);
    });
  });

  describe("pilot cap", () => {
    const prs = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        item(100 + index, { body: `Closes #${500 + index}` }),
      );

    test("is one exported limit of five open agent PRs", () => {
      expect(MAX_OPEN_AGENT_PRS).toBe(5);
    });

    test("is idle at the limit even when issues are ready", () => {
      expect(select({ ready: [item(1)], openPrs: prs(MAX_OPEN_AGENT_PRS) })).toEqual({
        status: "idle",
        reason: "pilot_cap",
      });
      expect(
        issueNumbers(select({ ready: [item(1)], openPrs: prs(MAX_OPEN_AGENT_PRS - 1) })),
      ).toEqual([1]);
    });

    test("lists no more issues than the PRs and sessions still to open one leave room for", () => {
      const ready = [item(1), item(2), item(3), item(4), item(5)];

      expect(issueNumbers(select({ ready, openPrs: prs(2) }))).toEqual([1, 2, 3]);
      expect(
        issueNumbers(select({ ready, openPrs: prs(2), inProgress: [item(90), item(91)] })),
      ).toEqual([1]);
    });

    test("does not count an in-progress issue that already has an open PR", () => {
      const openPrs = [item(100, { body: "Closes #90" }), item(101, { body: "Fixes #91" })];

      expect(
        issueNumbers(
          select({
            ready: [item(1), item(2), item(3), item(4)],
            openPrs,
            inProgress: [item(90), item(91)],
          }),
        ),
      ).toEqual([1, 2, 3]);
    });

    test("is idle when sessions still to open a PR use up the room", () => {
      expect(
        select({
          ready: [item(1)],
          inProgress: Array.from({ length: MAX_OPEN_AGENT_PRS }, (_, index) => item(90 + index)),
        }),
      ).toEqual({ status: "idle", reason: "pilot_cap" });
    });
  });

  test("tells dispatchable issues from held-back and closed ones", () => {
    expect(isDispatchable({ state: "open", labels: [AGENT_LABELS.ready] })).toBe(true);
    expect(isDispatchable({ state: "OPEN", labels: [AGENT_LABELS.ready] })).toBe(true);
    expect(isDispatchable({ state: "closed", labels: [AGENT_LABELS.ready] })).toBe(false);
    expect(isDispatchable({ state: "open", labels: [] })).toBe(false);
    expect(
      isDispatchable({ state: "open", labels: [AGENT_LABELS.ready], isPullRequest: true }),
    ).toBe(false);
  });
});

describe("takeIssues", () => {
  const TAKEN_AT = new Date(NOW).toISOString();

  const token = () => "t";

  test("marks each dispatchable issue with a timed comment before labeling it in progress", () => {
    const { client, writes } = fakeRepository([ready(11), ready(12)]);

    expect(takeIssues(client, [11, 12, 11], NOW, token)).toEqual({
      dispatchedAt: TAKEN_AT,
      taken: [11, 12],
      skipped: [],
      failed: [],
    });
    expect(writes).toEqual([
      `comment 11 ${formatDispatchComment(NOW, "t")}`,
      "label 11 agent:in-progress",
      `comment 12 ${formatDispatchComment(NOW, "t")}`,
      "label 12 agent:in-progress",
    ]);
    expect(formatDispatchComment(NOW, "t")).toContain(
      '<!-- merit-dispatch: {"takenAt":"2026-11-28T12:00:00.000Z","token":"t"} -->',
    );
  });

  test("re-reads each issue and skips any that is no longer dispatchable", () => {
    const { client, writes } = fakeRepository([
      ready(11, { labels: [AGENT_LABELS.ready, AGENT_LABELS.inProgress] }),
      ready(12, { labels: [AGENT_LABELS.ready, AGENT_LABELS.needsHuman] }),
      ready(13, { state: "closed" }),
      ready(14, { labels: [] }),
      ready(15),
    ]);

    expect(takeIssues(client, [11, 12, 13, 14, 15], NOW, token)).toEqual({
      dispatchedAt: TAKEN_AT,
      taken: [15],
      skipped: [11, 12, 13, 14].map((number) => ({ number, reason: "not dispatchable" })),
      failed: [],
    });
    expect(writes).toEqual([
      `comment 15 ${formatDispatchComment(NOW, "t")}`,
      "label 15 agent:in-progress",
    ]);
  });

  test("skips an issue an open PR closes, even one without any label", () => {
    const { client, writes } = fakeRepository([
      ready(11),
      ready(12),
      { number: 70, body: "Closes #11", isPullRequest: true },
    ]);

    expect(takeIssues(client, [11, 12], NOW, token)).toEqual({
      dispatchedAt: TAKEN_AT,
      taken: [12],
      skipped: [{ number: 11, reason: "an open pull request closes it" }],
      failed: [],
    });
    expect(writes).toEqual([
      `comment 12 ${formatDispatchComment(NOW, "t")}`,
      "label 12 agent:in-progress",
    ]);
  });

  describe("with a rival take of the same issue", () => {
    const takes = (labels = [AGENT_LABELS.ready]) => {
      const repository = fakeRepository([ready(11, { labels })]);

      const labeled = () => repository.writes.filter((write) => write.startsWith("label"));

      return { ...repository, labeled };
    };

    test("keeps the issue for the rival whose marker landed first", () => {
      const { client, writes, labeled } = takes();
      let rival: ReturnType<typeof takeIssues> | undefined;
      // The rival read, reserved, and labeled the issue after this take read it, before it posted.
      const late = guarded({
        ...client,
        postIssueComment: (number, body) => {
          rival ??= takeIssues(client, [number], NOW, () => "rival");
          return client.postIssueComment(number, body);
        },
      });

      expect(takeIssues(late, [11], NOW, () => "mine")).toEqual({
        dispatchedAt: TAKEN_AT,
        taken: [],
        skipped: [{ number: 11, reason: "another take reserved it" }],
        failed: [],
      });
      expect(rival).toEqual({ dispatchedAt: TAKEN_AT, taken: [11], skipped: [], failed: [] });
      expect(labeled()).toEqual(["label 11 agent:in-progress"]);
      expect(writes.at(-1)).toBe(`comment 11 ${formatDispatchComment(NOW, "mine")}`);
    });

    test("loses to a marker that landed after its own read of the issue", () => {
      const { client, labeled } = takes();
      expect(takeIssues(client, [11], NOW, () => "first").taken).toEqual([11]);

      // This take read the issue before the first take's marker and label landed.
      const stale = fakeRepository([ready(11)]).client;
      let staleReads = 2;
      const lagging = guarded({
        ...client,
        getIssue: (number) => (staleReads-- > 0 ? stale.getIssue(number) : client.getIssue(number)),
        listIssueComments: (number) =>
          staleReads-- > 0 ? stale.listIssueComments(number) : client.listIssueComments(number),
      });

      expect(takeIssues(lagging, [11], NOW, () => "second")).toMatchObject({
        taken: [],
        skipped: [{ number: 11, reason: "another take reserved it" }],
      });
      expect(labeled()).toEqual(["label 11 agent:in-progress"]);
    });

    test("does not post again while an unlabeled reservation is live, and takes it once expired", () => {
      const orphan = (hours: number) =>
        ready(11, {
          comments: [commentAgo(hours, formatDispatchComment(NOW - hours * HOUR, "failed-take"))],
        });

      const live = fakeRepository([orphan(DISPATCH_TIMEOUT_HOURS - 1)]);
      expect(takeIssues(live.client, [11], NOW, token).skipped).toEqual([
        { number: 11, reason: "another take reserved it" },
      ]);
      expect(live.writes).toEqual([]);

      const expired = fakeRepository([orphan(DISPATCH_TIMEOUT_HOURS + 1)]);
      expect(takeIssues(expired.client, [11], NOW, token).taken).toEqual([11]);
      expect(expired.writes).toEqual([
        `comment 11 ${formatDispatchComment(NOW, "t")}`,
        "label 11 agent:in-progress",
      ]);
    });

    test.each([
      { change: "is held back", heldBack: true, reason: "not dispatchable" },
      {
        change: "gets an open PR that closes it",
        heldBack: false,
        reason: "an open pull request closes it",
      },
    ])("does not label an issue that $change while it is reserved", ({ heldBack, reason }) => {
      const { client, writes } = fakeRepository([
        ready(11),
        { number: 70, body: "Closes #11", isPullRequest: true, state: "closed" },
      ]);
      let reserved = false;
      const changing = guarded({
        ...client,
        postIssueComment: (number, body) => {
          reserved = true;
          if (heldBack) {
            client.addLabels(number, [AGENT_LABELS.needsHuman]);
          }
          return client.postIssueComment(number, body);
        },
        listOpenPulls: () =>
          reserved && !heldBack ? [{ ...client.getPull(70), state: "open" }] : [],
      });

      expect(takeIssues(changing, [11], NOW, token).skipped).toEqual([{ number: 11, reason }]);
      expect(writes.filter((write) => write.includes("agent:in-progress"))).toEqual([]);
    });
  });

  test("reports the issue whose take failed and still takes the others", () => {
    const { client, writes } = fakeRepository([ready(11), ready(12), ready(13)]);
    const flaky = guarded({
      ...client,
      addLabels: (number, labels) => {
        if (number === 12) {
          throw new Error("label failed");
        }
        client.addLabels(number, labels);
      },
    });

    expect(takeIssues(flaky, [11, 12, 13], NOW, token)).toEqual({
      dispatchedAt: TAKEN_AT,
      taken: [11, 13],
      skipped: [],
      failed: [{ number: 12, error: "label failed" }],
    });
    expect(writes).toContain("label 13 agent:in-progress");
  });
});

describe("takePr", () => {
  const pr = (comments: IssueComment[] = []): FakeItem => ({
    number: 121,
    body: "Closes #21",
    isPullRequest: true,
    labels: [AGENT_LABELS.pr],
    comments,
  });

  test("reserves a stale pull request for one takeover session", () => {
    const { client, writes } = fakeRepository([pr()]);

    expect(takePr(client, 121, NOW, { token: "t" })).toEqual({
      status: "taken",
      number: 121,
      dispatchedAt: new Date(NOW).toISOString(),
    });
    expect(writes).toEqual([`comment 121 ${formatDispatchComment(NOW, "t")}`]);
  });

  const pull = { 121: { committedAt: hoursAgo(16) } };

  const answeredTakeover = () => [
    dispatchComment(4),
    commentAgo(3.5, agentText("Fixed and clean.")),
    commentAgo(3, "One more thing: please rename this."),
  ];

  test("retakes a pull request stale lists after the previous takeover answered", () => {
    const { client } = fakeRepository([pr(answeredTakeover())], pull);

    expect(findStalePrs(client, NOW).map(({ number }) => number)).toEqual([121]);
    expect(takePr(client, 121, NOW, { token: "t" })).toMatchObject({ status: "taken" });
    expect(readIssue(client, 121).dispatchedAt).toBe(new Date(NOW).toISOString());
  });

  test.each([
    { previous: "no takeover", comments: () => [] },
    { previous: "an answered takeover", comments: answeredTakeover },
  ])("starts only one of two rival takeovers after $previous", ({ comments }) => {
    const { client } = fakeRepository([pr(comments())], pull);
    let rival: ReturnType<typeof takePr> | undefined;
    const late = {
      ...client,
      postIssueComment: (number: number, body: string) => {
        rival ??= takePr(client, number, NOW, { token: "rival" });
        return client.postIssueComment(number, body);
      },
    };

    expect(takePr(late, 121, NOW, { token: "mine" })).toMatchObject({ status: "skipped" });
    expect(rival).toMatchObject({ status: "taken" });
  });

  test("skips a pull request a takeover younger than the timeout holds, and retakes an older one", () => {
    const { client } = fakeRepository([pr([dispatchComment(1)])], pull);
    expect(takePr(client, 121, NOW, { token: "t" })).toMatchObject({ status: "skipped" });
    expect(
      takePr(fakeRepository([pr([dispatchComment(DISPATCH_TIMEOUT_HOURS + 1)])]).client, 121, NOW, {
        token: "t",
      }),
    ).toMatchObject({ status: "taken" });
  });
});
