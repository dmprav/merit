import { describe, expect, test } from "vite-plus/test";

import { AGENT_LABELS, type IssueCommentRecord } from "../verification/agent-policy.ts";
import type { ChangedFile } from "../verification/verification-record.ts";
import type { GitHubRestClient } from "./github.ts";
import {
  areasOfIssue,
  DISPATCH_TIMEOUT_HOURS,
  findStalePrs,
  formatDispatchComment,
  isDispatchable,
  latestDispatchMs,
  MAX_OPEN_AGENT_PRS,
  normalizeRestChecks,
  normalizeStatusCheckRollup,
  openAgentPr,
  parseQueueArgs,
  reviewLabelFor,
  runQueueCommand,
  selectDispatchableIssues,
  sweepDispatches,
  takeIssues,
} from "./queue.ts";

const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
const HOUR = 60 * 60 * 1000;

const hoursAgo = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

const proposalBody = (paths: string[]) =>
  `Brief.\n\n<!-- merit-proposal: ${JSON.stringify({ paths, kind: "pr" })} -->`;

const dispatchComment = (hours: number, authorAssociation = "OWNER"): IssueCommentRecord => ({
  authorAssociation,
  body: formatDispatchComment(NOW - hours * HOUR),
});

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
  files = {} as Record<number, string[]>,
}) =>
  selectDispatchableIssues({
    ready,
    inProgress,
    openPrs,
    filesOfPr: (number) => files[number] ?? [],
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
      Array.from({ length: count }, (_, index) => item(100 + index, { body: `Closes #${index}` }));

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

describe("dispatch markers", () => {
  test("reads the latest takenAt from trusted comments and ignores the rest", () => {
    expect(latestDispatchMs([])).toBeNull();
    expect(
      latestDispatchMs([
        dispatchComment(10),
        dispatchComment(3),
        dispatchComment(1, "NONE"),
        { authorAssociation: "OWNER", body: "<!-- merit-dispatch: {not json} -->" },
        { authorAssociation: "OWNER", body: '<!-- merit-dispatch: {"takenAt":"soon"} -->' },
        { authorAssociation: "OWNER", body: "no marker" },
      ]),
    ).toBe(NOW - 3 * HOUR);
  });
});

describe("check normalization", () => {
  test("normalizes rolled-up checks and pending contexts", () => {
    expect(normalizeStatusCheckRollup(null)).toEqual([]);
    expect(
      normalizeStatusCheckRollup([
        { context: "verify", state: "EXPECTED" },
        { context: "CodeQL", state: "SUCCESS" },
      ]),
    ).toEqual([
      { name: "verify", status: "IN_PROGRESS", conclusion: null },
      { name: "CodeQL", status: "COMPLETED", conclusion: "SUCCESS" },
    ]);
  });

  test("deduplicates REST check runs by latest id per name and merges commit statuses", () => {
    expect(
      normalizeRestChecks({
        checkRuns: [
          { id: 100, name: "browser-storybook (4/5)", status: "completed", conclusion: "failure" },
          { id: 200, name: "browser-storybook (4/5)", status: "completed", conclusion: "success" },
          { id: 205, name: "verify", status: "completed", conclusion: "success" },
        ],
        statuses: [{ context: "CodeRabbit", state: "pending" }],
      }),
    ).toEqual([
      { name: "browser-storybook (4/5)", status: "COMPLETED", conclusion: "SUCCESS" },
      { name: "verify", status: "COMPLETED", conclusion: "SUCCESS" },
      { name: "CodeRabbit", status: "IN_PROGRESS", conclusion: null },
    ]);
  });
});

describe("queue arguments", () => {
  test("parses each command's positionals and options", () => {
    expect(parseQueueArgs(["issue", "130"])).toEqual({ command: "issue", issueNumber: 130 });
    expect(parseQueueArgs(["ready"])).toEqual({ command: "ready" });
    expect(parseQueueArgs(["take", "130", "131"])).toEqual({
      command: "take",
      issueNumbers: [130, 131],
    });
    expect(parseQueueArgs(["sweep"])).toEqual({ command: "sweep", apply: false });
    expect(parseQueueArgs(["sweep", "--apply"])).toEqual({ command: "sweep", apply: true });
    expect(parseQueueArgs(["stale"])).toEqual({ command: "stale" });
    expect(parseQueueArgs(["escalate", "221", "--reason", " CI is red "])).toEqual({
      command: "escalate",
      targetNumber: 221,
      reason: "CI is red",
    });
  });

  // Number.parseInt("12abc") is 12, so a typo would take or escalate a different issue.
  test.each([
    {
      args: ["issue", "12abc"],
      error: '<issue-number> must be a whole number of at least 1 (got "12abc").',
    },
    {
      args: ["take", "130", "1e3"],
      error: '<issue-number> must be a whole number of at least 1 (got "1e3").',
    },
    {
      args: ["escalate", "12.5", "--reason", "stuck"],
      error: '<issue-or-pr-number> must be a whole number of at least 1 (got "12.5").',
    },
  ])("rejects a malformed number in $args", ({ args, error }) => {
    expect(() => parseQueueArgs(args)).toThrow(error);
  });

  // An ignored typo would dispatch or release work the caller did not ask for.
  test.each([
    { args: ["sweep", "--aply"], error: /Unknown option '--aply'/ },
    { args: ["take"], error: /Usage: queue\.ts take/ },
    { args: ["ready", "130"], error: /Unexpected argument/ },
    { args: ["stale", "--apply"], error: /Unknown option '--apply'/ },
    { args: ["escalate", "221"], error: /Usage: queue\.ts escalate/ },
    { args: ["open-pr", "--title", "T", "--head", "b"], error: /Usage: queue\.ts open-pr/ },
    {
      args: ["open-pr", "--title", "T", "--head", "b", "--body-file", "pr.md", "--body", "x"],
      error: /Usage: queue\.ts open-pr/,
    },
    ...["next", "claim", "record-shepherd", "threads", "reply-thread", "unknown"].map((name) => ({
      args: [name, "130"],
      error: new RegExp(`Unknown queue command "${name}"`),
    })),
  ])("rejects $args", ({ args, error }) => {
    expect(() => parseQueueArgs(args)).toThrow(error);
  });

  test("accepts an explicitly empty inline pull request body", () => {
    expect(parseQueueArgs(["open-pr", "--title", "T", "--head", "b", "--body="])).toEqual({
      command: "open-pr",
      title: "T",
      head: "b",
      base: "main",
      body: "",
    });
  });
});

/** One issue or pull request the fake repository holds. */
type FakeItem = {
  number: number;
  title?: string;
  body?: string;
  state?: "open" | "closed";
  labels?: string[];
  isPullRequest?: boolean;
  comments?: IssueCommentRecord[];
};

type FakePull = {
  headSha?: string;
  headRefName?: string;
  author?: string;
  mergedAt?: string | null;
  closedAt?: string | null;
  committedAt?: string;
  checkRuns?: Array<{ id: number; name: string; status: string; conclusion: string | null }>;
  reviews?: Array<{ author: string | null; submittedAt: string | null }>;
  reviewComments?: Array<{ author: string | null; createdAt: string }>;
  files?: string[];
};

/**
 * A repository as GitHub's REST API reports it, recording every write in order. Reading an
 * operation the fake does not implement fails the test.
 */
const fakeRepository = (
  items: FakeItem[],
  pulls: Record<number, FakePull> = {},
): { client: GitHubRestClient; writes: string[]; reads: string[] } => {
  const writes: string[] = [];
  const reads: string[] = [];
  const store = items.map((entry) => ({
    title: `Item ${entry.number}`,
    body: "",
    state: "open" as const,
    labels: [] as string[],
    isPullRequest: false,
    comments: [] as IssueCommentRecord[],
    ...entry,
  }));

  const find = (number: number) => {
    const found = store.find((entry) => entry.number === number);
    if (!found) {
      throw new Error(`no fake item #${number}`);
    }
    return found;
  };

  const pull = (number: number): Required<FakePull> => ({
    headSha: "abcdef1234567",
    headRefName: `claude/issue-${number}`,
    author: "agent",
    mergedAt: null,
    closedAt: null,
    committedAt: hoursAgo(0),
    checkRuns: [],
    reviews: [],
    reviewComments: [],
    files: [],
    ...pulls[number],
  });

  const asRest = (entry: (typeof store)[number]) => ({
    number: entry.number,
    state: entry.state,
    title: entry.title,
    body: entry.body,
    labels: entry.labels,
    commentCount: entry.comments.length,
    isPullRequest: entry.isPullRequest,
  });

  const client: Partial<GitHubRestClient> = {
    getIssue: (number) => asRest(find(number)),
    listOpenIssues: (label) =>
      store.filter((entry) => entry.state === "open" && entry.labels.includes(label)).map(asRest),
    listClosedIssues: (label, since) => {
      reads.push(`listClosedIssues ${label} since ${since}`);
      return store
        .filter((entry) => entry.state === "closed" && entry.labels.includes(label))
        .map(asRest);
    },
    listIssueComments: (number) => find(number).comments,
    getPull: (number) => {
      const data = pull(number);
      const entry = find(number);
      return {
        number,
        title: entry.title,
        body: entry.body,
        author: data.author,
        state: entry.state,
        mergedAt: data.mergedAt,
        closedAt: data.closedAt,
        labels: entry.labels,
        headRefName: data.headRefName,
        headSha: data.headSha,
      };
    },
    getCommitDate: (sha) => {
      const owner = Object.keys(pulls).find((number) => pull(Number(number)).headSha === sha);
      return pull(Number(owner)).committedAt;
    },
    listCommitChecks: (sha) => ({
      checkRuns: Object.keys(pulls)
        .map((number) => pull(Number(number)))
        .filter((data) => data.headSha === sha)
        .flatMap((data) => data.checkRuns),
      statuses: [],
    }),
    listPullFiles: (number) => pull(number).files,
    listReviews: (number) => pull(number).reviews,
    listReviewComments: (number) =>
      pull(number).reviewComments.map((comment, index) => ({
        id: index + 1,
        path: "a.ts",
        author_association: "NONE",
        user: comment.author === null ? null : { login: comment.author },
        body: "Fix this",
        created_at: comment.createdAt,
      })),
    postIssueComment: (number, body) => {
      writes.push(`comment ${number} ${body}`);
    },
    addLabels: (number, labels) => {
      writes.push(`label ${number} ${labels.join(",")}`);
    },
    removeLabel: (number, label) => {
      writes.push(`unlabel ${number} ${label}`);
    },
    closeIssueAsNotPlanned: (number) => {
      writes.push(`close ${number} not_planned`);
    },
  };
  return { client: guarded(client), writes, reads };
};

/** Fails the test on any operation the fake does not implement, instead of returning undefined. */
const guarded = (client: Partial<GitHubRestClient>): GitHubRestClient =>
  new Proxy(client, {
    get: (target, name) => {
      const operation: unknown = Reflect.get(target, name);
      if (typeof operation !== "function") {
        throw new Error(`unexpected GitHub call: ${String(name)}`);
      }
      return operation;
    },
  }) as GitHubRestClient;

const ready = (number: number, extra: Partial<FakeItem> = {}): FakeItem => ({
  number,
  labels: [AGENT_LABELS.ready],
  ...extra,
});

describe("takeIssues", () => {
  test("marks each dispatchable issue with a timed comment before labeling it in progress", () => {
    const { client, writes } = fakeRepository([ready(11), ready(12)]);

    expect(takeIssues(client, [11, 12, 11], NOW)).toEqual({ taken: [11, 12], skipped: [] });
    expect(writes).toEqual([
      `comment 11 ${formatDispatchComment(NOW)}`,
      "label 11 agent:in-progress",
      `comment 12 ${formatDispatchComment(NOW)}`,
      "label 12 agent:in-progress",
    ]);
    expect(formatDispatchComment(NOW)).toContain(
      '<!-- merit-dispatch: {"takenAt":"2026-11-28T12:00:00.000Z"} -->',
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

    expect(takeIssues(client, [11, 12, 13, 14, 15], NOW)).toEqual({
      taken: [15],
      skipped: [11, 12, 13, 14].map((number) => ({ number, reason: "not dispatchable" })),
    });
    expect(writes).toEqual([
      `comment 15 ${formatDispatchComment(NOW)}`,
      "label 15 agent:in-progress",
    ]);
  });
});

describe("sweepDispatches", () => {
  const inProgress = (number: number, comments: IssueCommentRecord[], body = ""): FakeItem => ({
    number,
    body,
    labels: [AGENT_LABELS.ready, AGENT_LABELS.inProgress],
    comments,
  });

  const closedPr = (
    number: number,
    body: string,
    comments: IssueCommentRecord[] = [],
  ): FakeItem => ({
    number,
    body,
    state: "closed",
    isPullRequest: true,
    labels: [AGENT_LABELS.pr],
    comments,
  });

  test("states the timeout as six hours", () => {
    expect(DISPATCH_TIMEOUT_HOURS).toBe(6);
  });

  test("releases an in-progress issue with no open PR once its dispatch is older than the timeout", () => {
    const { client, writes } = fakeRepository([
      inProgress(11, [dispatchComment(DISPATCH_TIMEOUT_HOURS + 1)]),
      inProgress(12, [dispatchComment(DISPATCH_TIMEOUT_HOURS - 1)]),
      inProgress(13, [dispatchComment(DISPATCH_TIMEOUT_HOURS)]),
    ]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [{ number: 11, takenAt: hoursAgo(DISPATCH_TIMEOUT_HOURS + 1) }],
      rejected: [],
    });
    expect(writes).toEqual(["unlabel 11 agent:in-progress"]);
  });

  test("measures the timeout from the latest dispatch, not the first", () => {
    const { client, writes } = fakeRepository([
      inProgress(11, [dispatchComment(30), dispatchComment(2)]),
    ]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW }).released).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("keeps an issue an open PR links, and one whose dispatch time is unknown", () => {
    const { client, writes } = fakeRepository([
      inProgress(11, [dispatchComment(20)]),
      inProgress(12, []),
      inProgress(13, [dispatchComment(20, "NONE")]),
      {
        number: 50,
        body: "Closes #11",
        isPullRequest: true,
        labels: [AGENT_LABELS.pr],
      },
    ]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW }).released).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("rejects an issue whose PR was closed without merging since the issue was taken", () => {
    const { client, writes, reads } = fakeRepository(
      [
        inProgress(11, [dispatchComment(5)]),
        closedPr(50, "Closes #11", [
          { authorAssociation: "OWNER", body: "Not worth the churn.\n<!-- marker -->" },
          { authorAssociation: "NONE", body: "Looks fine to me" },
        ]),
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [],
      rejected: [{ number: 11, pullRequest: 50, reason: "Not worth the churn." }],
    });
    expect(reads).toEqual([`listClosedIssues agent:pr since ${hoursAgo(5)}`]);
    expect(writes).toEqual([
      "label 11 wontfix",
      "comment 11 Not worth the churn.\n\nPull request #50 was closed without merging.",
      "unlabel 11 agent:in-progress",
      "close 11 not_planned",
    ]);
  });

  test("gives a generic reason when no maintainer commented on the closed PR", () => {
    const { client, writes } = fakeRepository(
      [
        inProgress(11, [dispatchComment(5)]),
        closedPr(50, "Closes #11", [{ authorAssociation: "NONE", body: "drive-by" }]),
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW }).rejected).toEqual([
      { number: 11, pullRequest: 50, reason: "Closed without merging" },
    ]);
    expect(writes).toContain("comment 11 Closed without merging (pull request #50).");
  });

  test("takes the reason from the latest of several PRs closed for the issue", () => {
    const { client } = fakeRepository(
      [
        inProgress(11, [dispatchComment(9)]),
        closedPr(50, "Closes #11", [
          { authorAssociation: "OWNER", body: "First attempt was wrong." },
        ]),
        closedPr(51, "Closes #11", [{ authorAssociation: "OWNER", body: "Second attempt too." }]),
        closedPr(52, "Closes #11", [{ authorAssociation: "OWNER", body: "Early attempt." }]),
      ],
      {
        50: { closedAt: hoursAgo(3) },
        51: { closedAt: hoursAgo(1) },
        52: { closedAt: hoursAgo(5) },
      },
    );

    expect(sweepDispatches(client, { apply: false, nowMs: NOW }).rejected).toEqual([
      { number: 11, pullRequest: 51, reason: "Second attempt too." },
    ]);
  });

  test("leaves a PR that merged, or closed before the issue was last taken, alone", () => {
    const { client, writes } = fakeRepository(
      [
        inProgress(11, [dispatchComment(5)]),
        inProgress(12, [dispatchComment(5)]),
        closedPr(50, "Closes #11"),
        closedPr(51, "Closes #12"),
      ],
      { 50: { mergedAt: hoursAgo(1), closedAt: hoursAgo(1) }, 51: { closedAt: hoursAgo(8) } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [],
      rejected: [],
    });
    expect(writes).toEqual([]);
  });

  test("leaves an issue alone while another open PR links it, even after one PR closed", () => {
    const { client, writes } = fakeRepository(
      [
        inProgress(11, [dispatchComment(20)]),
        closedPr(50, "Closes #11"),
        { number: 60, body: "Closes #11", isPullRequest: true, labels: [AGENT_LABELS.pr] },
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toMatchObject({
      released: [],
      rejected: [],
    });
    expect(writes).toEqual([]);
  });

  test("reports what it would change without writing anything unless applied", () => {
    const { client, writes } = fakeRepository(
      [
        inProgress(11, [dispatchComment(20)]),
        inProgress(12, [dispatchComment(5)]),
        closedPr(50, "Closes #12"),
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: false, nowMs: NOW })).toEqual({
      applied: false,
      released: [{ number: 11, takenAt: hoursAgo(20) }],
      rejected: [{ number: 12, pullRequest: 50, reason: "Closed without merging" }],
    });
    expect(writes).toEqual([]);
  });

  test("reads nothing more when no issue is in progress", () => {
    const { client } = fakeRepository([ready(11)]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [],
      rejected: [],
    });
  });
});

describe("findStalePrs", () => {
  const openPr = (number: number, extra: Partial<FakeItem> = {}): FakeItem => ({
    number,
    body: `Closes #${number - 100}`,
    isPullRequest: true,
    labels: [AGENT_LABELS.pr],
    ...extra,
  });

  const OLD = hoursAgo(DISPATCH_TIMEOUT_HOURS + 1);
  const failedVerify = [{ id: 1, name: "verify", status: "completed", conclusion: "failure" }];

  const stale = (items: FakeItem[], pulls: Record<number, FakePull>) =>
    findStalePrs(fakeRepository(items, pulls).client, NOW);

  test("lists an old head commit whose required check failed", () => {
    expect(
      stale([openPr(121)], {
        121: { headSha: "f00dfeed1234", committedAt: OLD, checkRuns: failedVerify },
      }),
    ).toEqual([
      {
        number: 121,
        headRefName: "claude/issue-121",
        issueNumber: 21,
        reason: "verify failed on f00dfee",
      },
    ]);
  });

  test("lists an old head commit that a review or review comment followed", () => {
    const reviewed = hoursAgo(DISPATCH_TIMEOUT_HOURS);
    const result = stale([openPr(121), openPr(122), openPr(123)], {
      121: {
        headSha: "aaaaaaa1",
        committedAt: OLD,
        reviews: [{ author: "dev", submittedAt: reviewed }],
      },
      122: {
        headSha: "bbbbbbb2",
        committedAt: OLD,
        reviewComments: [{ author: "coderabbitai", createdAt: reviewed }],
      },
      123: { headSha: "ccccccc3", committedAt: OLD },
    });

    expect(result.map(({ number, reason }) => [number, reason])).toEqual([
      [121, "review activity after the head commit"],
      [122, "review activity after the head commit"],
    ]);
  });

  test("ignores reviews that came before the head commit, are pending, or are the author's own", () => {
    expect(
      stale([openPr(121)], {
        121: {
          headSha: "aaaaaaa1",
          committedAt: OLD,
          reviews: [
            { author: "dev", submittedAt: hoursAgo(DISPATCH_TIMEOUT_HOURS + 3) },
            { author: "dev", submittedAt: null },
            { author: "agent", submittedAt: hoursAgo(1) },
          ],
          reviewComments: [{ author: "agent", createdAt: hoursAgo(1) }],
        },
      }),
    ).toEqual([]);
  });

  test("leaves a head commit newer than the timeout alone, however red or reviewed", () => {
    expect(
      stale([openPr(121)], {
        121: {
          headSha: "aaaaaaa1",
          committedAt: hoursAgo(DISPATCH_TIMEOUT_HOURS),
          checkRuns: failedVerify,
          reviews: [{ author: "dev", submittedAt: hoursAgo(1) }],
        },
      }),
    ).toEqual([]);
  });

  test("leaves an old green, unreviewed PR alone", () => {
    expect(
      stale([openPr(121)], {
        121: {
          headSha: "aaaaaaa1",
          committedAt: OLD,
          checkRuns: [{ id: 1, name: "verify", status: "completed", conclusion: "success" }],
        },
      }),
    ).toEqual([]);
  });

  test("does not list a PR whose only failing check is not the required one", () => {
    expect(
      stale([openPr(121)], {
        121: {
          headSha: "aaaaaaa1",
          committedAt: OLD,
          checkRuns: [
            { id: 1, name: "verify", status: "completed", conclusion: "success" },
            { id: 2, name: "CodeRabbit", status: "completed", conclusion: "failure" },
          ],
        },
      }),
    ).toEqual([]);
  });

  test("does not list a red PR whose required check is still running", () => {
    expect(
      stale([openPr(121)], {
        121: {
          headSha: "aaaaaaa1",
          committedAt: OLD,
          checkRuns: [{ id: 1, name: "verify", status: "in_progress", conclusion: null }],
        },
      }),
    ).toEqual([]);
  });

  test("leaves PRs handed to a human, and PRs a takeover session recently marked, alone", () => {
    expect(
      stale(
        [
          openPr(121, { labels: [AGENT_LABELS.pr, AGENT_LABELS.needsHuman] }),
          openPr(122, { comments: [dispatchComment(1)] }),
          openPr(123, { comments: [dispatchComment(DISPATCH_TIMEOUT_HOURS + 2)] }),
        ],
        {
          121: { headSha: "aaaaaaa1", committedAt: OLD, checkRuns: failedVerify },
          122: { headSha: "bbbbbbb2", committedAt: OLD, checkRuns: failedVerify },
          123: { headSha: "ccccccc3", committedAt: OLD, checkRuns: failedVerify },
        },
      ).map((pr) => pr.number),
    ).toEqual([123]);
  });

  test("names no issue for a PR that closes none", () => {
    expect(
      stale([openPr(121, { body: "No link" })], {
        121: { headSha: "aaaaaaa1", committedAt: OLD, checkRuns: failedVerify },
      }),
    ).toMatchObject([{ number: 121, issueNumber: null }]);
  });
});

describe("review label", () => {
  test.each([
    { name: "a docs page", paths: ["docs/guides/testing.md"], label: "agent:skim" },
    {
      name: "tests in one slice",
      paths: ["capabilities/reviews/business/src/a.test.ts"],
      label: "agent:skim",
    },
    {
      name: "production code",
      paths: ["capabilities/reviews/business/src/a.ts"],
      label: "agent:read",
    },
    {
      name: "tests across slices",
      paths: ["tooling/agents/a.test.ts", "docs/a.test.ts"],
      label: "agent:read",
    },
    // A README is a Tier 1 doc, but under tooling/agents/ it is a protected path.
    {
      name: "a Tier 1 doc under a protected path",
      paths: ["tooling/agents/README.md"],
      label: "agent:read",
    },
    {
      name: "a docs page beside a protected file",
      paths: ["docs/guides/testing.md", ".github/workflows/verify.yml"],
      label: "agent:read",
    },
  ])("labels $name $label", ({ paths, label }) => {
    expect(reviewLabelFor(paths)).toBe(label);
  });
});

describe("openAgentPr", () => {
  const fakePullClient = ({
    existing = null,
    existingLabels = [] as string[],
    failLabel = false,
  }: {
    existing?: { number: number; url: string; headRefName: string } | null;
    existingLabels?: string[];
    failLabel?: boolean;
  } = {}) => {
    const created: Array<{ title: string; head: string; base: string; body: string }> = [];
    const calls: string[] = [];
    const client = {
      findOpenPull: () => existing,
      createPull: (pull: { title: string; head: string; base: string; body: string }) => {
        created.push(pull);
        return { number: 301, url: "https://github.com/pr/301", headRefName: pull.head };
      },
      addLabels: (number: number, labels: readonly string[]) => {
        if (failLabel) {
          throw new Error("label failed");
        }
        calls.push(`label ${number} ${labels.join(",")}`);
      },
      removeLabel: (number: number, label: string) => {
        calls.push(`unlabel ${number} ${label}`);
      },
      getPull: () => ({ labels: existingLabels }) as ReturnType<GitHubRestClient["getPull"]>,
    };
    return { client, created, calls };
  };

  const pullRequest = {
    title: "fix: guard",
    head: "claude/issue-130",
    base: "main",
    body: "Closes #130",
  };
  const docsChange: ChangedFile[] = [{ status: "modified", path: "docs/guides/testing.md" }];
  const codeChange: ChangedFile[] = [{ status: "modified", path: "app/src/main.ts" }];

  test("creates a pull request labeled agent:pr and agent:skim for a Tier 1 diff", () => {
    const { client, created, calls } = fakePullClient();

    expect(openAgentPr(client, pullRequest, docsChange, () => {})).toEqual({
      status: "created",
      number: 301,
      url: "https://github.com/pr/301",
      headRefName: "claude/issue-130",
      reviewLabel: "agent:skim",
    });
    expect(created).toEqual([pullRequest]);
    expect(calls).toEqual(["label 301 agent:pr,agent:skim"]);
  });

  test("labels everything else agent:read", () => {
    const { client, calls } = fakePullClient();

    expect(openAgentPr(client, pullRequest, codeChange, () => {}).reviewLabel).toBe("agent:read");
    expect(calls).toEqual(["label 301 agent:pr,agent:read"]);
  });

  test("labels a diff that touches a protected path agent:read even when it is only docs", () => {
    const { client, calls } = fakePullClient();

    openAgentPr(
      client,
      pullRequest,
      [{ status: "modified", path: "tooling/agents/README.md" }],
      () => {},
    );
    expect(calls).toEqual(["label 301 agent:pr,agent:read"]);
  });

  test("requires the body to close an issue, before opening anything", () => {
    const { client, created } = fakePullClient();

    expect(() =>
      openAgentPr(client, { ...pullRequest, body: "Relates to #130" }, docsChange, () => {}),
    ).toThrow("Closes #<issue-number>");
    expect(created).toEqual([]);
  });

  test("refuses a diff that modifies or deletes an applied migration, but not a new one", () => {
    for (const status of ["modified", "deleted"] as const) {
      const { client, created } = fakePullClient();
      expect(() =>
        openAgentPr(
          client,
          pullRequest,
          [{ status, path: "foundation/db/database/migrations/0000_initial.sql" }],
          () => {},
        ),
      ).toThrow("never modify or delete an applied SQL migration");
      expect(created).toEqual([]);
    }

    const { client } = fakePullClient();
    expect(
      openAgentPr(
        client,
        pullRequest,
        [{ status: "added", path: "foundation/db/database/migrations/0099_new.sql" }],
        () => {},
      ).reviewLabel,
    ).toBe("agent:read");
  });

  test("reuses the open pull request and swaps a review label its diff no longer earns", () => {
    const existing = { number: 299, url: "https://github.com/pr/299", headRefName: "b" };
    const { client, created, calls } = fakePullClient({
      existing,
      existingLabels: ["agent:pr", "agent:skim"],
    });

    expect(openAgentPr(client, pullRequest, codeChange, () => {})).toEqual({
      status: "reused",
      ...existing,
      reviewLabel: "agent:read",
    });
    expect(created).toEqual([]);
    expect(calls).toEqual(["label 299 agent:pr,agent:read", "unlabel 299 agent:skim"]);
  });

  test("keeps a reused pull request's matching review label without removing anything", () => {
    const existing = { number: 299, url: "https://github.com/pr/299", headRefName: "b" };
    const { client, calls } = fakePullClient({
      existing,
      existingLabels: ["agent:pr", "agent:read"],
    });

    openAgentPr(client, pullRequest, codeChange, () => {});
    expect(calls).toEqual(["label 299 agent:pr,agent:read"]);
  });

  test("reports an unlabeled pull request before rethrowing the labeling failure", () => {
    const warnings: string[] = [];
    const { client } = fakePullClient({ failLabel: true });

    expect(() =>
      openAgentPr(client, pullRequest, docsChange, (line) => warnings.push(line)),
    ).toThrow("label failed");
    expect(warnings.map((line): unknown => JSON.parse(line))).toEqual([
      {
        status: "created_unlabeled",
        number: 301,
        url: "https://github.com/pr/301",
        headRefName: "claude/issue-130",
      },
    ]);
  });
});

describe("runQueueCommand", () => {
  const deps = (client: GitHubRestClient, changedFiles: ChangedFile[] = []) => ({
    client,
    now: () => NOW,
    readFile: (path: string) => `Closes #130 (contents of ${path})`,
    changedFiles: (base: string) => {
      expect(base).toBe("main");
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

  test("takes the issues it is given and prints one JSON line", () => {
    const { client, writes } = fakeRepository([
      ready(12),
      ready(13, { labels: [AGENT_LABELS.ready, AGENT_LABELS.inProgress] }),
    ]);

    expect(runQueueCommand(parseQueueArgs(["take", "12", "13"]), deps(client))).toBe(
      '{"taken":[12],"skipped":[{"number":13,"reason":"not dispatchable"}]}',
    );
    expect(writes).toEqual([
      `comment 12 ${formatDispatchComment(NOW)}`,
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
          committedAt: hoursAgo(9),
          reviews: [{ author: "dev", submittedAt: hoursAgo(2) }],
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
          reason: "review activity after the head commit",
        },
      ],
    });
    expect(writes).toEqual([]);
  });

  test("escalates by labeling and commenting, printing one JSON line", () => {
    const { client, writes } = fakeRepository([ready(221)]);

    expect(
      runQueueCommand(parseQueueArgs(["escalate", "221", "--reason", "CI is red"]), deps(client)),
    ).toBe('{"status":"escalated","number":221}');
    expect(writes).toEqual([
      "label 221 agent:needs-human",
      "comment 221 Escalating to human: CI is red",
    ]);
  });

  test("opens a pull request with the body read from --body-file and the diff against the base", () => {
    const calls: string[] = [];
    const client = guarded({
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
        parseQueueArgs(["open-pr", "--title", "T", "--head", "b", "--body-file", "pr.md"]),
        deps(client, [{ status: "modified", path: "docs/README.md" }]),
      ),
    ).toBe(
      '{"status":"created","number":301,"url":"https://github.com/pr/301","headRefName":"b","reviewLabel":"agent:skim"}',
    );
    expect(calls).toEqual([
      "create Closes #130 (contents of pr.md)",
      "label 301 agent:pr,agent:skim",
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
        },
        null,
        2,
      ),
    );
  });
});
