import { describe, expect, test } from "vite-plus/test";

import { AGENT_LABELS, isAgentAuthored, withAgentFooter } from "../verification/agent-policy.ts";
import type { ChangedFile } from "../verification/verification-record.ts";
import type { GitHubRestClient, IssueComment } from "./github.ts";
import {
  areasOfIssue,
  applyAutoMerge,
  DISPATCH_TIMEOUT_HOURS,
  HUMAN_COMMENT_WAIT_HOURS,
  findStalePrs,
  formatDispatchComment,
  hasPassedRequiredCheck,
  isDispatchable,
  closedAgentTags,
  latestDispatchMs,
  MAX_OPEN_AGENT_PRS,
  normalizeRestChecks,
  normalizeStatusCheckRollup,
  openAgentPr,
  parseQueueArgs,
  rejectionReasonFor,
  reviewLabelFor,
  runQueueCommand,
  selectDispatchableIssues,
  sweepDispatches,
  takeIssues,
  takePr,
} from "./queue.ts";
import { formatStateComment, SKIPPED_LINE_PREFIX } from "./scout/state-comments.ts";
import { SCOUT_STATE_ISSUE_NUMBER } from "./scout/state-marker.ts";

const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
const HOUR = 60 * 60 * 1000;

const hoursAgo = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

const proposalBody = (paths: string[]) =>
  `Brief.\n\n<!-- merit-proposal: ${JSON.stringify({ paths, kind: "pr" })} -->`;

let commentIds = 0;

/** A comment that arrived `hours` ago; the maintainer's unless told otherwise. */
const commentAgo = (
  hours: number,
  body: string,
  { authorAssociation = "OWNER", isBot = false } = {},
): IssueComment => {
  commentIds += 1;
  return { id: commentIds, authorAssociation, body, createdAt: hoursAgo(hours), isBot };
};

const dispatchComment = (hours: number, authorAssociation = "OWNER"): IssueComment =>
  commentAgo(hours, formatDispatchComment(NOW - hours * HOUR), { authorAssociation });

/** Text an agent wrote, with its footer, under the maintainer's own login. */
const agentText = (text: string) => withAgentFooter(text);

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

describe("dispatch markers", () => {
  test("ends the dispatch comment with the agent footer", () => {
    expect(isAgentAuthored(formatDispatchComment(NOW))).toBe(true);
  });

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

  test("passes verify only when every result under its name succeeded", () => {
    const passed = (statuses: Array<{ context: string; state: string }>) =>
      hasPassedRequiredCheck(
        normalizeRestChecks({
          checkRuns: [{ id: 1, name: "verify", status: "completed", conclusion: "success" }],
          statuses,
        }),
      );

    expect(passed([])).toBe(true);
    expect(passed([{ context: "verify", state: "success" }])).toBe(true);
    expect(passed([{ context: "verify", state: "failure" }])).toBe(false);
    expect(passed([{ context: "verify", state: "pending" }])).toBe(false);
    expect(hasPassedRequiredCheck([])).toBe(false);
    expect(
      hasPassedRequiredCheck([{ name: "verify", status: "COMPLETED", conclusion: "SKIPPED" }]),
    ).toBe(false);
  });
});

describe("queue arguments", () => {
  test("parses each command's positionals and options", () => {
    expect(parseQueueArgs(["issue", "130"])).toEqual({ command: "issue", issueNumber: 130 });
    expect(parseQueueArgs(["ready"])).toEqual({ command: "ready" });
    expect(parseQueueArgs(["take-pr", "121"])).toEqual({ command: "take-pr", prNumber: 121 });
    expect(parseQueueArgs(["take", "130", "131"])).toEqual({
      command: "take",
      issueNumbers: [130, 131],
    });
    expect(parseQueueArgs(["sweep"])).toEqual({ command: "sweep", apply: false });
    expect(parseQueueArgs(["sweep", "--apply"])).toEqual({ command: "sweep", apply: true });
    expect(parseQueueArgs(["stale"])).toEqual({ command: "stale" });
    expect(parseQueueArgs(["desk"])).toEqual({ command: "desk", apply: false });
    expect(parseQueueArgs(["desk", "--apply"])).toEqual({ command: "desk", apply: true });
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
      error: '<issue-or-pr-number> must be a whole number of at least 1 (got "12abc").',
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
    { args: ["desk", "--aply"], error: /Unknown option '--aply'/ },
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

  test("parses check with and without --apply", () => {
    expect(parseQueueArgs(["check"])).toEqual({ command: "check", apply: false });
    expect(parseQueueArgs(["check", "--apply"])).toEqual({ command: "check", apply: true });
    expect(() => parseQueueArgs(["check", "--now"])).toThrow(/Usage: queue\.ts check/);
  });

  test("passes the dispatch a session noted to open-pr", () => {
    expect(
      parseQueueArgs(["open-pr", "--title", "T", "--head", "b", "--body=", "--dispatched-at", "x"]),
    ).toMatchObject({ command: "open-pr", dispatchedAt: "x" });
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
  stateReason?: string | null;
  labels?: string[];
  isPullRequest?: boolean;
  comments?: IssueComment[];
  createdAt?: string;
  closedAt?: string | null;
  /** When a pull request merged; GitHub reports it on the issue listing too. */
  mergedAt?: string | null;
};

type FakePull = {
  headSha?: string;
  draft?: boolean;
  mergeable?: boolean | null;
  headRefName?: string;
  mergedAt?: string | null;
  closedAt?: string | null;
  committedAt?: string;
  checkRuns?: Array<{
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    completedAt?: string | null;
  }>;
  /** Reviews and replies come from the shared maintainer login unless they name another author. */
  reviews?: Array<{
    body: string;
    submittedAt: string | null;
    authorAssociation?: string;
    state?: string;
    isBot?: boolean;
  }>;
  reviewComments?: Array<{
    body: string;
    createdAt: string;
    authorAssociation?: string;
    login?: string;
  }>;
  /** The review threads, by the 1-based position of their comments in `reviewComments`; unset fails the read. */
  threads?: Array<{ resolved: boolean; commentIds: number[] }>;
  /** Null stands for a listing GitHub cut short. */
  files?: string[] | null;
  /** Whether GitHub auto-merge is on. */
  autoMerge?: boolean;
};

/**
 * A repository as GitHub's REST API reports it, recording every write in order. Reading an
 * operation the fake does not implement fails the test.
 */
const fakeRepository = (
  items: FakeItem[],
  pulls: Record<number, FakePull> = {},
): {
  client: GitHubRestClient;
  writes: string[];
  reads: string[];
  /** Reopens an issue as the maintainer would, outside the client. */
  reopen: (number: number) => void;
} => {
  const writes: string[] = [];
  const reads: string[] = [];
  const autoMergeOn = new Map<number, boolean>();
  const store = items.map((entry) => ({
    title: `Item ${entry.number}`,
    body: "",
    state: "open" as "open" | "closed",
    stateReason: null as string | null,
    labels: [] as string[],
    isPullRequest: false,
    comments: [] as IssueComment[],
    createdAt: hoursAgo(0),
    closedAt: null as string | null,
    mergedAt: null as string | null,
    ...entry,
  }));

  const find = (number: number) => {
    const found = store.find((entry) => entry.number === number);
    if (!found) {
      throw new Error(`no fake item #${number}`);
    }
    return found;
  };

  const pull = (
    number: number,
  ): Required<Omit<FakePull, "threads">> & Pick<FakePull, "threads"> => ({
    headSha: "abcdef1234567",
    headRefName: `claude/issue-${number}`,
    draft: false,
    mergeable: null,
    mergedAt: null,
    closedAt: null,
    committedAt: hoursAgo(0),
    checkRuns: [],
    reviews: [],
    reviewComments: [],
    files: [],
    autoMerge: false,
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
    stateReason: entry.stateReason,
    createdAt: entry.createdAt,
    closedAt: entry.closedAt,
    mergedAt: entry.mergedAt,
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
    listIssueComments: (number) =>
      number === SCOUT_STATE_ISSUE_NUMBER
        ? [...(store.find((entry) => entry.number === number)?.comments ?? [])]
        : [...find(number).comments],
    getPull: (number) => {
      const data = pull(number);
      const entry = find(number);
      return {
        number,
        title: entry.title,
        body: entry.body,
        state: entry.state,
        mergedAt: data.mergedAt,
        closedAt: data.closedAt,
        draft: data.draft,
        mergeable: data.mergeable,
        autoMerge: autoMergeOn.get(number) ?? data.autoMerge,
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
    listOpenPulls: () =>
      store
        .filter((entry) => entry.state === "open" && entry.isPullRequest)
        .map((entry) => client.getPull?.(entry.number) as ReturnType<GitHubRestClient["getPull"]>),
    listPullFiles: (number) => pull(number).files,
    listPullFileChanges: () => [],
    listReviews: (number) =>
      pull(number).reviews.map((review) => ({
        authorAssociation: "OWNER",
        state: "COMMENTED",
        isBot: false,
        ...review,
      })),
    listReviewComments: (number) =>
      pull(number).reviewComments.map((comment, index) => ({
        id: index + 1,
        path: "a.ts",
        author_association: comment.authorAssociation ?? "OWNER",
        user: { login: comment.login ?? "someone" },
        isBot: comment.login?.endsWith("[bot]") ?? false,
        body: comment.body,
        created_at: comment.createdAt,
      })),
    listReviewThreads: (number) => {
      const { threads } = pulls[number] ?? {};
      if (!threads) {
        throw new Error("no ccr endpoint");
      }
      return threads;
    },
    enableAutoMerge: (number) => {
      writes.push(`auto-merge on ${number}`);
      autoMergeOn.set(number, true);
    },
    disableAutoMerge: (number) => {
      writes.push(`auto-merge off ${number}`);
      autoMergeOn.set(number, false);
    },
    postIssueComment: (number, body) => {
      writes.push(`comment ${number} ${body}`);
      commentIds += 1;
      find(number).comments.push({
        id: commentIds,
        authorAssociation: "OWNER",
        body,
        createdAt: hoursAgo(0),
        isBot: false,
      });
      return commentIds;
    },
    addLabels: (number, labels) => {
      writes.push(`label ${number} ${labels.join(",")}`);
      const entry = store.find((candidate) => candidate.number === number);
      entry?.labels.push(...labels.filter((label) => !entry.labels.includes(label)));
    },
    removeLabel: (number, label) => {
      writes.push(`unlabel ${number} ${label}`);
      const entry = store.find((candidate) => candidate.number === number);
      if (entry) {
        entry.labels = entry.labels.filter((existing) => existing !== label);
      }
    },
    closeIssueAsNotPlanned: (number) => {
      writes.push(`close ${number} not_planned`);
      find(number).state = "closed";
    },
    createIssue: ({ title, body, labels }) => {
      const number = Math.max(0, ...store.map((entry) => entry.number)) + 1;
      writes.push(`create ${title} [${labels.join(",")}] ${body}`);
      store.push({
        number,
        title,
        body,
        state: "open",
        stateReason: null,
        labels: [...labels],
        isPullRequest: false,
        comments: [],
        createdAt: hoursAgo(0),
        closedAt: null,
        mergedAt: null,
      });
      return { number, url: `https://github.com/issues/${number}` };
    },
    updateIssueBody: (number, body) => {
      writes.push(`body ${number} ${body}`);
      find(number).body = body;
    },
  };

  const reopen = (number: number) => {
    Object.assign(find(number), { state: "open", stateReason: "reopened" });
  };

  return { client: guarded(client), writes, reads, reopen };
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

    expect(takePr(client, 121, NOW, "t")).toEqual({
      status: "taken",
      number: 121,
      dispatchedAt: new Date(NOW).toISOString(),
    });
    expect(writes).toEqual([`comment 121 ${formatDispatchComment(NOW, "t")}`]);
  });

  test("of two checks taking the same pull request, only the first marker's starts a session", () => {
    const { client } = fakeRepository([pr()]);
    let rival: ReturnType<typeof takePr> | undefined;
    const late = {
      ...client,
      postIssueComment: (number: number, body: string) => {
        rival ??= takePr(client, number, NOW, "rival");
        return client.postIssueComment(number, body);
      },
    };

    expect(takePr(late, 121, NOW, "mine")).toMatchObject({ status: "skipped" });
    expect(rival).toMatchObject({ status: "taken" });
  });

  test("skips a pull request a takeover younger than the timeout holds, and retakes an older one", () => {
    expect(takePr(fakeRepository([pr([dispatchComment(1)])]).client, 121, NOW, "t")).toMatchObject({
      status: "skipped",
    });
    expect(
      takePr(
        fakeRepository([pr([dispatchComment(DISPATCH_TIMEOUT_HOURS + 1)])]).client,
        121,
        NOW,
        "t",
      ),
    ).toMatchObject({ status: "taken" });
  });
});

describe("sweepDispatches", () => {
  const inProgress = (number: number, comments: IssueComment[], body = ""): FakeItem => ({
    number,
    body,
    labels: [AGENT_LABELS.ready, AGENT_LABELS.inProgress],
    comments,
  });

  const closedPr = (number: number, body: string, comments: IssueComment[] = []): FakeItem => ({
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
      unmarked: [],
    });
    expect(writes).toEqual(["unlabel 11 agent:in-progress"]);
  });

  test("does not release a dispatch a check took again after the sweep listed the issue", () => {
    const repository = fakeRepository([
      inProgress(11, [dispatchComment(DISPATCH_TIMEOUT_HOURS + 1)]),
    ]);
    const client = {
      ...repository.client,
      getIssue: (number: number) => {
        // Another sweep released it and a check took it again between the listing and the release.
        repository.client.postIssueComment(number, formatDispatchComment(NOW, "retake"));
        return repository.client.getIssue(number);
      },
    };

    expect(sweepDispatches(client, { apply: true, nowMs: NOW }).released).toEqual([]);
    expect(repository.writes.filter((write) => write.startsWith("unlabel"))).toEqual([]);
  });

  test("measures the timeout from the latest dispatch, not the first", () => {
    const { client, writes } = fakeRepository([
      inProgress(11, [dispatchComment(30), dispatchComment(2)]),
    ]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW }).released).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("keeps an issue any open PR links, labeled agent:pr or not", () => {
    const { client, writes } = fakeRepository([
      inProgress(11, [dispatchComment(20)]),
      inProgress(12, [dispatchComment(20)]),
      { number: 50, body: "Closes #11", isPullRequest: true, labels: [AGENT_LABELS.pr] },
      { number: 51, body: "Closes #12", isPullRequest: true },
    ]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW }).released).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("reports an in-progress issue with no trusted dispatch marker, and leaves it alone", () => {
    const { client, writes } = fakeRepository([
      inProgress(12, []),
      inProgress(13, [dispatchComment(20, "NONE")]),
    ]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [],
      rejected: [],
      unmarked: [12, 13],
    });
    expect(writes).toEqual([]);
  });

  test("rejects an issue whose PR was closed without merging since the issue was taken", () => {
    const { client, writes, reads } = fakeRepository(
      [
        inProgress(11, [dispatchComment(5)]),
        closedPr(50, "Closes #11", [
          commentAgo(2, "Not worth the churn.\n<!-- marker -->"),
          commentAgo(2, "Looks fine to me", { authorAssociation: "NONE" }),
        ]),
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [],
      rejected: [{ number: 11, pullRequest: 50, reason: "Not worth the churn." }],
      unmarked: [],
    });
    expect(reads).toEqual([
      `listClosedIssues agent:in-progress since ${hoursAgo(7 * 24)}`,
      `listClosedIssues agent:pr since ${hoursAgo(5)}`,
    ]);
    expect(writes).toEqual([
      "label 11 wontfix",
      `comment 11 ${agentText("Not worth the churn.\n\nPull request #50 was closed without merging.")}`,
      "close 11 not_planned",
      "unlabel 11 agent:in-progress",
    ]);
  });

  test("waits out the grace period after the close, then rejects with the reason posted in it", () => {
    const closedAtMs = NOW - 2 * 60_000;
    const lateReason = {
      ...commentAgo(0, "Superseded by #77."),
      createdAt: new Date(closedAtMs + 3 * 60_000).toISOString(),
    };
    const { client, writes } = fakeRepository(
      // Dispatched long ago, so the issue would otherwise be released as timed out.
      [
        inProgress(11, [dispatchComment(DISPATCH_TIMEOUT_HOURS + 1)]),
        closedPr(50, "Closes #11", [lateReason]),
      ],
      { 50: { closedAt: new Date(closedAtMs).toISOString() } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toMatchObject({
      released: [],
      rejected: [],
    });
    expect(writes).toEqual([]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW + 10 * 60_000 }).rejected).toEqual([
      { number: 11, pullRequest: 50, reason: "Superseded by #77." },
    ]);
    expect(writes).toContain("close 11 not_planned");
  });

  test("gives a generic reason when no maintainer commented on the closed PR", () => {
    const { client, writes } = fakeRepository(
      [
        inProgress(11, [dispatchComment(5)]),
        closedPr(50, "Closes #11", [commentAgo(2, "drive-by", { authorAssociation: "NONE" })]),
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW }).rejected).toEqual([
      { number: 11, pullRequest: 50, reason: "Closed without merging" },
    ]);
    expect(writes).toContain(
      `comment 11 ${agentText("Closed without merging (pull request #50).")}`,
    );
  });

  test("does not take an agent's own comment, under the maintainer's login, for the reason", () => {
    const { client } = fakeRepository(
      [
        inProgress(11, [dispatchComment(9)]),
        closedPr(50, "Closes #11", [
          commentAgo(4, "Prefer the shorter name."),
          commentAgo(2, agentText("Escalating to human: unsure about the name.")),
        ]),
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: false, nowMs: NOW }).rejected).toEqual([
      { number: 11, pullRequest: 50, reason: "Prefer the shorter name." },
    ]);
  });

  test("takes the reason from the latest of several PRs closed for the issue", () => {
    const { client } = fakeRepository(
      [
        inProgress(11, [dispatchComment(9)]),
        closedPr(50, "Closes #11", [commentAgo(4, "First attempt was wrong.")]),
        closedPr(51, "Closes #11", [commentAgo(2, "Second attempt too.")]),
        closedPr(52, "Closes #11", [commentAgo(6, "Early attempt.")]),
      ],
      {
        50: { closedAt: hoursAgo(3) },
        51: { closedAt: hoursAgo(1) },
        52: { closedAt: hoursAgo(5) },
      },
    );

    expect(sweepDispatches(client, { apply: false, nowMs: NOW }).rejected).toEqual([
      expect.objectContaining({ pullRequest: 51, reason: "Second attempt too." }),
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
      unmarked: [],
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

  test("does nothing again for an issue that closed since it was listed", () => {
    const { client, writes } = fakeRepository(
      [inProgress(11, [dispatchComment(5)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );
    const raced = guarded({
      ...client,
      getIssue: (number) => ({ ...client.getIssue(number), state: "closed" }),
    });

    expect(sweepDispatches(raced, { apply: true, nowMs: NOW }).rejected).toEqual([]);
    expect(writes).toEqual([]);
  });

  test.each([
    { change: "reopened", now: { state: "open" as const } },
    { change: "merged", now: { mergedAt: hoursAgo(0) } },
  ])("writes nothing when the PR was $change after the sweep listed it", ({ now }) => {
    const { client, writes } = fakeRepository(
      [inProgress(11, [dispatchComment(5)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );
    let reads = 0;
    const raced = guarded({
      ...client,
      getPull: (number) => {
        reads += 1;
        const pr = client.getPull(number);
        // The first read lists the PR as closed; the next, just before writing, sees the change.
        return reads === 1 ? pr : { ...pr, ...now };
      },
    });

    expect(sweepDispatches(raced, { apply: true, nowMs: NOW }).rejected).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("releases a rejected issue on the next sweep when the last one stopped after closing it", () => {
    const { client, writes } = fakeRepository(
      [
        inProgress(11, [dispatchComment(5)]),
        closedPr(50, "Closes #11"),
        // Closed without a rejection: a merged issue keeps its label, as before.
        { number: 12, state: "closed", labels: [AGENT_LABELS.inProgress] },
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );
    let unlabelFails = true;
    const flaky = guarded({
      ...client,
      removeLabel: (number, label) => {
        if (unlabelFails) {
          throw new Error("unlabel failed");
        }
        client.removeLabel(number, label);
      },
    });

    expect(() => sweepDispatches(flaky, { apply: true, nowMs: NOW })).toThrow("unlabel failed");
    expect(writes).toEqual([
      "label 11 wontfix",
      `comment 11 ${agentText("Closed without merging (pull request #50).")}`,
      "close 11 not_planned",
    ]);

    unlabelFails = false;
    expect(sweepDispatches(flaky, { apply: true, nowMs: NOW })).toMatchObject({ rejected: [] });
    expect(writes.slice(3)).toEqual(["unlabel 11 agent:in-progress"]);
  });

  test("does not post the rejection comment twice after an interrupted sweep", () => {
    const comment = agentText("Closed without merging (pull request #50).");
    const { client, writes } = fakeRepository(
      [inProgress(11, [dispatchComment(5), commentAgo(1, comment)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );

    sweepDispatches(client, { apply: true, nowMs: NOW });
    expect(writes).toEqual([
      "label 11 wontfix",
      "close 11 not_planned",
      "unlabel 11 agent:in-progress",
    ]);
  });

  test("leaves alone an issue the maintainer reopened after this sweep rejected it", () => {
    const comment = agentText("Closed without merging (pull request #50).");
    const { client, writes } = fakeRepository(
      [inProgress(11, [dispatchComment(5), commentAgo(1, comment)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );
    const reopened = guarded({
      ...client,
      getIssue: (number) => ({ ...client.getIssue(number), stateReason: "reopened" }),
    });

    expect(sweepDispatches(reopened, { apply: true, nowMs: NOW }).rejected).toEqual([]);
    expect(writes).toEqual(["unlabel 11 agent:in-progress"]);
  });

  test("releases a reopened rejection whose sweep failed to remove agent:in-progress", () => {
    const { client, writes, reopen } = fakeRepository(
      [inProgress(11, [dispatchComment(5)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );
    let unlabelFails = true;
    const flaky = guarded({
      ...client,
      removeLabel: (number, label) => {
        if (unlabelFails) {
          throw new Error("unlabel failed");
        }
        client.removeLabel(number, label);
      },
    });
    expect(() => sweepDispatches(flaky, { apply: true, nowMs: NOW })).toThrow("unlabel failed");

    reopen(11);
    unlabelFails = false;
    expect(sweepDispatches(flaky, { apply: true, nowMs: NOW }).rejected).toEqual([]);
    expect(writes.slice(3)).toEqual(["unlabel 11 agent:in-progress"]);
    const issue = client.getIssue(11);
    expect(issue.state).toBe("open");
    expect(issue.labels).not.toContain(AGENT_LABELS.inProgress);
  });

  test("a dry run skips a reopened rejection as an applied sweep would", () => {
    const comment = agentText("Closed without merging (pull request #50).");
    const { client, writes } = fakeRepository(
      [inProgress(11, [dispatchComment(5), commentAgo(1, comment)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );
    const reopened = guarded({
      ...client,
      getIssue: (number) => ({ ...client.getIssue(number), stateReason: "reopened" }),
    });

    expect(sweepDispatches(reopened, { apply: false, nowMs: NOW }).rejected).toEqual([]);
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
      unmarked: [],
    });
    expect(writes).toEqual([]);
  });

  test("reads nothing more when no issue is in progress", () => {
    const { client } = fakeRepository([ready(11)]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [],
      rejected: [],
      unmarked: [],
    });
  });
});

describe("rejectionReasonFor", () => {
  const closedAtMs = NOW - HOUR;

  test("ignores bots, agent text, untrusted authors, and comments long after the close", () => {
    expect(
      rejectionReasonFor(
        [
          commentAgo(3, "Not this way."),
          commentAgo(2, "Bot summary", { isBot: true }),
          commentAgo(2, agentText("Escalating to human: blocked.")),
          commentAgo(2, "Drive-by", { authorAssociation: "NONE" }),
          commentAgo(0, "Thanks for the work, closing the loop later."),
        ],
        closedAtMs,
      ),
    ).toBe("Not this way.");
  });

  test("accepts a closing comment posted moments after the close", () => {
    expect(
      rejectionReasonFor(
        [
          {
            ...commentAgo(1, "Wrong direction."),
            createdAt: new Date(closedAtMs + 60_000).toISOString(),
          },
        ],
        closedAtMs,
      ),
    ).toBe("Wrong direction.");
  });
});

describe("closedAgentTags", () => {
  test("lists closed agent issues and pull requests as session tags, once each", () => {
    const { client, reads } = fakeRepository([
      {
        number: 7,
        labels: [AGENT_LABELS.inProgress, AGENT_LABELS.ready],
        state: "closed",
        closedAt: hoursAgo(47),
      },
      {
        number: 8,
        labels: [AGENT_LABELS.pr],
        isPullRequest: true,
        state: "closed",
        closedAt: hoursAgo(1),
      },
      {
        number: 6,
        labels: [AGENT_LABELS.pr],
        isPullRequest: true,
        state: "closed",
        closedAt: hoursAgo(49),
      },
      { number: 9, labels: [AGENT_LABELS.pr], isPullRequest: true },
    ]);

    expect(closedAgentTags(client, NOW)).toEqual(["issue:7", "pr:8"]);
    expect(reads).toContain(`listClosedIssues agent:pr since ${hoursAgo(48)}`);
  });

  test("keeps an issue whose pull request is still open", () => {
    const { client } = fakeRepository(
      [
        { number: 5, labels: [AGENT_LABELS.inProgress], state: "closed", closedAt: hoursAgo(1) },
        { number: 10, labels: [AGENT_LABELS.pr], isPullRequest: true },
      ],
      { 10: { headRefName: "claude/issue-5" } },
    );

    expect(closedAgentTags(client, NOW)).toEqual([]);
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

  const TIMEOUT = DISPATCH_TIMEOUT_HOURS;
  const OLD = hoursAgo(TIMEOUT + 10);

  const failedVerify = (completedHoursAgo: number) => [
    {
      id: 1,
      name: "verify",
      status: "completed",
      conclusion: "failure",
      completedAt: hoursAgo(completedHoursAgo),
    },
  ];

  const review = (hours: number, body = "Please change this.") => ({
    body,
    submittedAt: hoursAgo(hours),
  });

  const replyComment = (hours: number, body: string) => ({ body, createdAt: hoursAgo(hours) });

  const stale = (
    items: FakeItem[],
    pulls: Record<number, FakePull>,
    warn: (line: string) => void = () => {},
  ) => findStalePrs(fakeRepository(items, pulls).client, NOW, warn);

  test("lists a head whose required check failed, past the timeout, with nothing since", () => {
    expect(
      stale([openPr(121)], {
        121: {
          headSha: "f00dfeed1234",
          committedAt: OLD,
          checkRuns: failedVerify(TIMEOUT + 1),
        },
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

  test("does not list a red verify the session has already commented on", () => {
    expect(
      stale(
        [openPr(121, { comments: [commentAgo(TIMEOUT, agentText("Looking at the failure."))] })],
        {
          121: { committedAt: OLD, checkRuns: failedVerify(TIMEOUT + 1) },
        },
      ),
    ).toEqual([]);
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: OLD,
          checkRuns: failedVerify(TIMEOUT + 1),
          reviewComments: [replyComment(TIMEOUT, agentText("Fixing it."))],
        },
      }),
    ).toEqual([]);
  });

  test("does not list a red verify newer than the timeout, or still running", () => {
    expect(
      stale([openPr(121)], {
        121: { committedAt: OLD, checkRuns: failedVerify(TIMEOUT - 1) },
      }),
    ).toEqual([]);
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: OLD,
          checkRuns: [{ id: 1, name: "verify", status: "in_progress", conclusion: null }],
        },
      }),
    ).toEqual([]);
  });

  test("lists a CodeRabbit review the session never answered once it is past the timeout", () => {
    const result = stale([openPr(121), openPr(122)], {
      121: { headSha: "aaaaaaa1", committedAt: OLD, reviews: [review(TIMEOUT + 1, "")] },
      122: {
        headSha: "bbbbbbb2",
        committedAt: OLD,
        reviewComments: [replyComment(TIMEOUT + 2, "Nit: rename this.")],
      },
    });

    expect(result.map(({ number, reason }) => [number, reason])).toEqual([
      [121, "review or comment unanswered by the session"],
      [122, "review or comment unanswered by the session"],
    ]);
  });

  test("does not list a review that is still within the timeout, or still pending", () => {
    expect(
      stale([openPr(121), openPr(122)], {
        121: {
          headSha: "aaaaaaa1",
          committedAt: OLD,
          reviews: [review(HUMAN_COMMENT_WAIT_HOURS - 1)],
        },
        122: {
          headSha: "bbbbbbb2",
          committedAt: OLD,
          reviews: [{ body: "Draft", submittedAt: null }],
        },
      }),
    ).toEqual([]);
  });

  describe("human and bot events", () => {
    const HUMAN_WAIT = HUMAN_COMMENT_WAIT_HOURS;
    const base = { committedAt: OLD };

    const packet = (hours: number) =>
      commentAgo(hours, "<!-- merit-review-packet --> ## Review Packet", {
        isBot: true,
        authorAssociation: "CONTRIBUTOR",
      });

    const summary = (hours: number) =>
      commentAgo(hours, "<!-- coderabbit-ai-generated:v1 --> Summary", {
        isBot: true,
        authorAssociation: "NONE",
      });

    const botReview = (hours: number, state: string) => ({
      ...review(hours, ""),
      isBot: true,
      authorAssociation: "NONE",
      state,
    });

    const botReply = (hours: number) => ({
      ...replyComment(hours, "Consider renaming."),
      login: "coderabbitai[bot]",
      authorAssociation: "NONE",
    });

    test("lists a trusted human's comment after the shorter human wait, not before", () => {
      expect(
        stale([openPr(121, { comments: [commentAgo(HUMAN_WAIT + 1, "Please rework.")] })], {
          121: base,
        }).map((pr) => pr.number),
      ).toEqual([121]);
      expect(
        stale([openPr(121, { comments: [commentAgo(HUMAN_WAIT - 1, "Please rework.")] })], {
          121: base,
        }),
      ).toEqual([]);
    });

    test("keeps the dispatch wait for an untrusted human", () => {
      const comment = (hours: number) =>
        commentAgo(hours, "Drive-by.", { authorAssociation: "NONE" });

      expect(stale([openPr(121, { comments: [comment(TIMEOUT - 1)] })], { 121: base })).toEqual([]);
      expect(
        stale([openPr(121, { comments: [comment(TIMEOUT + 1)] })], { 121: base }).map(
          (pr) => pr.number,
        ),
      ).toEqual([121]);
    });

    test("does not list a green PR whose only events are bot summaries and review packets", () => {
      // The shape of #528 to #532: edited CodeRabbit and Review Packet comments after the push.
      expect(
        stale([openPr(121, { comments: [summary(TIMEOUT + 4), packet(TIMEOUT + 3)] })], {
          121: {
            ...base,
            checkRuns: [{ id: 1, name: "verify", status: "completed", conclusion: "success" }],
            reviews: [botReview(TIMEOUT + 2, "COMMENTED")],
          },
        }),
      ).toEqual([]);
    });

    test("does not list a bot comment in a resolved thread, and lists one in an open thread", () => {
      const pulls = (resolved: boolean) => ({
        121: {
          ...base,
          reviewComments: [botReply(TIMEOUT + 2)],
          threads: [{ resolved, commentIds: [1] }],
        },
      });

      expect(stale([openPr(121)], pulls(true))).toEqual([]);
      expect(stale([openPr(121)], pulls(false)).map((pr) => pr.number)).toEqual([121]);
    });

    test("does not list a trusted human's approval with no body", () => {
      const approval = (hours: number, body: string) => ({
        ...review(hours, body),
        state: "APPROVED",
      });

      expect(
        stale([openPr(121)], { 121: { ...base, reviews: [approval(HUMAN_WAIT + 1, "")] } }),
      ).toEqual([]);
      expect(
        stale([openPr(121)], {
          121: { ...base, reviews: [approval(HUMAN_WAIT + 1, "Fix the typo.")] },
        }).map((pr) => pr.number),
      ).toEqual([121]);
    });

    test("lists a human review and a human reply after the human wait, not before", () => {
      const human = (hours: number) => ({
        ...replyComment(hours, "Why this?"),
        authorAssociation: "OWNER",
      });

      for (const [reviews, reviewComments] of [
        [(hours: number) => [review(hours)], () => []],
        [() => [], (hours: number) => [human(hours)]],
      ] as const) {
        expect(
          stale([openPr(121)], {
            121: {
              ...base,
              reviews: reviews(HUMAN_WAIT + 1),
              reviewComments: reviewComments(HUMAN_WAIT + 1),
            },
          }).map((pr) => pr.number),
        ).toEqual([121]);
        expect(
          stale([openPr(121)], {
            121: {
              ...base,
              reviews: reviews(HUMAN_WAIT - 1),
              reviewComments: reviewComments(HUMAN_WAIT - 1),
            },
          }),
        ).toEqual([]);
      }
    });

    test("reads no threads for bot comments the session already answered, and warns once when they cannot be read", () => {
      const warnings: string[] = [];
      const answered = {
        ...base,
        reviewComments: [
          botReply(TIMEOUT + 9),
          { ...replyComment(TIMEOUT + 8, agentText("Done.")), authorAssociation: "OWNER" },
        ],
      };
      expect(stale([openPr(121)], { 121: answered }, (line) => warnings.push(line))).toEqual([]);
      expect(warnings).toEqual([]);

      stale(
        [openPr(121)],
        { 121: { ...base, reviewComments: [botReply(TIMEOUT + 2), botReply(TIMEOUT + 3)] } },
        (line) => warnings.push(line),
      );
      expect(warnings).toEqual([
        expect.stringMatching(/^Review threads of #121 could not be read/),
      ]);
    });

    test("lists a bot comment when the threads cannot be read", () => {
      expect(
        stale([openPr(121)], { 121: { ...base, reviewComments: [botReply(TIMEOUT + 2)] } }).map(
          (pr) => pr.number,
        ),
      ).toEqual([121]);
    });

    test("lists a bot review that requests changes, once past the dispatch timeout", () => {
      expect(
        stale([openPr(121)], {
          121: { ...base, reviews: [botReview(TIMEOUT + 1, "CHANGES_REQUESTED")] },
        }).map((pr) => pr.number),
      ).toEqual([121]);
      expect(
        stale([openPr(121)], {
          121: { ...base, reviews: [botReview(TIMEOUT - 1, "CHANGES_REQUESTED")] },
        }),
      ).toEqual([]);
    });

    test("still lists a red verify beside bot noise", () => {
      expect(
        stale([openPr(121, { comments: [summary(TIMEOUT + 4)] })], {
          121: { ...base, checkRuns: failedVerify(TIMEOUT + 1) },
        }).map((pr) => pr.reason),
      ).toEqual(["verify failed on abcdef1"]);
    });
  });

  test("does not list a PR waiting on the maintainer after the session answered CodeRabbit", () => {
    expect(
      stale(
        [openPr(121, { comments: [commentAgo(TIMEOUT + 7, "Walkthrough", { isBot: true })] })],
        {
          121: {
            committedAt: hoursAgo(TIMEOUT + 8),
            reviews: [review(TIMEOUT + 6, "")],
            reviewComments: [
              replyComment(TIMEOUT + 6, "Nit: rename this."),
              replyComment(TIMEOUT + 4, agentText("Renamed in the next commit.")),
            ],
          },
        },
      ),
    ).toEqual([]);
  });

  test("lists a maintainer review under the PR author's own login, once unanswered past the timeout", () => {
    // The maintainer and the agents share one login, so only the footer tells them apart.
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: OLD,
          reviews: [
            review(TIMEOUT + 3, "Please split this."),
            review(TIMEOUT + 5, agentText("Done.")),
          ],
        },
      }).map((pr) => pr.number),
    ).toEqual([121]);
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: OLD,
          reviews: [
            review(TIMEOUT + 3, "Please split this."),
            review(TIMEOUT + 1, agentText("Split.")),
          ],
        },
      }),
    ).toEqual([]);
  });

  test("lists a PR whose newest outside event came after the session's last answer", () => {
    expect(
      stale([openPr(121, { comments: [commentAgo(TIMEOUT + 6, agentText("Pushed a fix."))] })], {
        121: {
          committedAt: OLD,
          reviews: [review(TIMEOUT + 2, "Still wrong.")],
          reviewComments: [replyComment(TIMEOUT + 5, "Looks wrong.")],
        },
      }).map((pr) => pr.number),
    ).toEqual([121]);
  });

  test("measures from the latest commit, so a fresh push answers everything before it", () => {
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: hoursAgo(TIMEOUT + 1),
          reviews: [review(TIMEOUT + 4)],
          checkRuns: failedVerify(TIMEOUT + 5),
        },
      }),
    ).toEqual([]);
  });

  test("leaves an old green, unreviewed PR alone", () => {
    expect(
      stale([openPr(121)], {
        121: {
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
          committedAt: OLD,
          checkRuns: [
            { id: 1, name: "verify", status: "completed", conclusion: "success" },
            { id: 2, name: "CodeRabbit", status: "completed", conclusion: "failure" },
          ],
        },
      }),
    ).toEqual([]);
  });

  describe("takeover marker", () => {
    const unanswered = { committedAt: OLD, checkRuns: failedVerify(TIMEOUT + 3) };

    const items = (...comments: IssueComment[]) => [openPr(121, { comments })];

    test("reserves the PR while it is younger than the timeout, even with new events", () => {
      expect(stale(items(dispatchComment(TIMEOUT - 1)), { 121: unanswered })).toEqual([]);
      expect(
        stale(items(dispatchComment(TIMEOUT - 1)), {
          121: { ...unanswered, reviews: [review(TIMEOUT + 2)] },
        }),
      ).toEqual([]);
    });

    test("lists the PR again once it expires with the work still unanswered", () => {
      expect(
        stale(items(dispatchComment(TIMEOUT + 2)), { 121: unanswered }).map((pr) => pr.reason),
      ).toEqual(["verify failed on abcdef1"]);
    });

    test("is answered by owner activity after it", () => {
      expect(
        stale(items(dispatchComment(TIMEOUT + 2), commentAgo(TIMEOUT + 1, agentText("Fixing."))), {
          121: unanswered,
        }),
      ).toEqual([]);
      expect(
        stale(items(dispatchComment(TIMEOUT + 2)), {
          121: { ...unanswered, committedAt: hoursAgo(TIMEOUT + 1) },
        }),
      ).toEqual([]);
    });
  });

  test("counts footer text from an untrusted author as outside activity, not the owner's", () => {
    const spoofed = agentText("Handled, nothing to do here.");

    const pulls = (extra: FakePull) => ({ 121: { committedAt: OLD, ...extra } });

    for (const authorAssociation of ["NONE", "CONTRIBUTOR"]) {
      // A spoofed footer neither answers the red check nor hides itself as the owner's reply.
      expect(
        stale(
          [openPr(121, { comments: [commentAgo(TIMEOUT + 1, spoofed, { authorAssociation })] })],
          {
            121: { committedAt: OLD, checkRuns: failedVerify(TIMEOUT + 2) },
          },
        ).map((pr) => pr.number),
      ).toEqual([121]);
      expect(
        stale(
          [openPr(121)],
          pulls({ reviews: [{ ...review(TIMEOUT + 1, spoofed), authorAssociation }] }),
        ).map((pr) => pr.number),
      ).toEqual([121]);
      expect(
        stale(
          [openPr(121)],
          pulls({
            checkRuns: failedVerify(TIMEOUT + 2),
            reviewComments: [{ ...replyComment(TIMEOUT + 1, spoofed), authorAssociation }],
          }),
        ).map((pr) => pr.number),
      ).toEqual([121]);
      // With every check green, the spoofed footer alone must make the PR stale on each surface.
      expect(
        stale(
          [openPr(121, { comments: [commentAgo(TIMEOUT + 1, spoofed, { authorAssociation })] })],
          pulls({}),
        ).map((pr) => pr.number),
      ).toEqual([121]);
      expect(
        stale(
          [openPr(121)],
          pulls({
            reviewComments: [{ ...replyComment(TIMEOUT + 1, spoofed), authorAssociation }],
          }),
        ).map((pr) => pr.number),
      ).toEqual([121]);
    }
  });

  test("does not take an unfooted takeover marker for an outsider's comment", () => {
    const marker = commentAgo(
      TIMEOUT + 2,
      `<!-- merit-dispatch: ${JSON.stringify({ takenAt: hoursAgo(TIMEOUT + 2) })} -->`,
    );

    expect(stale([openPr(121, { comments: [marker] })], { 121: { committedAt: OLD } })).toEqual([]);
  });

  test("leaves PRs handed to a human alone", () => {
    expect(
      stale([openPr(121, { labels: [AGENT_LABELS.pr, AGENT_LABELS.needsHuman] })], {
        121: { committedAt: OLD, checkRuns: failedVerify(TIMEOUT + 1) },
      }),
    ).toEqual([]);
  });

  test("lists a handed-back PR once its maintainer comment goes unanswered", () => {
    expect(
      stale(
        [
          openPr(121, {
            comments: [
              commentAgo(TIMEOUT + 9, agentText("Escalating to human: unsure.")),
              commentAgo(TIMEOUT + 2, "Go with option B."),
            ],
          }),
        ],
        { 121: { committedAt: OLD } },
      ).map((pr) => pr.number),
    ).toEqual([121]);
  });

  test("counts a failed verify that has no completion time, unless the owner acted after the head", () => {
    const undated = [{ id: 1, name: "verify", status: "completed", conclusion: "failure" }];

    expect(
      stale([openPr(121)], { 121: { committedAt: OLD, checkRuns: undated } }).map(
        (pr) => pr.reason,
      ),
    ).toEqual([expect.stringMatching(/^verify failed on /)]);
    expect(
      stale([openPr(121, { comments: [commentAgo(TIMEOUT + 2, agentText("Looking into it."))] })], {
        121: { committedAt: OLD, checkRuns: undated },
      }),
    ).toEqual([]);
  });

  test("names no issue for a PR that closes none", () => {
    expect(
      stale([openPr(121, { body: "No link" })], {
        121: { committedAt: OLD, checkRuns: failedVerify(TIMEOUT + 1) },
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
      name: "tests in another slice",
      paths: ["capabilities/grants/business/src/b.test.ts"],
      label: "agent:skim",
    },
    // Each test alone is Tier 1 and unprotected, so only the cross-slice rule makes this read.
    {
      name: "tests across slices",
      paths: [
        "capabilities/reviews/business/src/a.test.ts",
        "capabilities/grants/business/src/b.test.ts",
      ],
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
  /** The dispatch the session noted when it started: an hour ago. */
  const DISPATCHED_AT = hoursAgo(1);

  const fakePullClient = ({
    existing = null,
    existingLabels = [] as string[],
    existingBody = "Closes #130",
    failLabel = false,
    issue = {},
  }: {
    existing?: { number: number; url: string; headRefName: string } | null;
    existingLabels?: string[];
    existingBody?: string;
    failLabel?: boolean;
    issue?: { state?: string; labels?: string[]; comments?: IssueComment[] };
  } = {}) => {
    const {
      state = "open",
      labels = [AGENT_LABELS.ready, AGENT_LABELS.inProgress],
      comments = [dispatchComment(1)],
    } = issue;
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
      getPull: () =>
        ({ labels: existingLabels, body: existingBody }) as ReturnType<GitHubRestClient["getPull"]>,
      getIssue: (number: number) => ({
        number,
        state,
        title: "T",
        body: "",
        labels,
        commentCount: comments.length,
        isPullRequest: false,
        createdAt: hoursAgo(0),
        closedAt: null,
        mergedAt: null,
      }),
      listIssueComments: () => comments,
    };
    return { client, created, calls };
  };

  const pullRequest = {
    title: "fix: guard",
    head: "claude/issue-130",
    base: "main",
    body: "Closes #130",
  };
  /** What a session that still owns the issue passes. */
  const owned = { ...pullRequest, dispatchedAt: DISPATCHED_AT };
  const docsChange: ChangedFile[] = [{ status: "modified", path: "docs/guides/testing.md" }];
  const codeChange: ChangedFile[] = [{ status: "modified", path: "app/src/main.ts" }];

  test("creates a pull request labeled agent:pr and agent:skim for a Tier 1 diff", () => {
    const { client, created, calls } = fakePullClient();

    expect(openAgentPr(client, owned, docsChange, () => {})).toEqual({
      status: "created",
      number: 301,
      url: "https://github.com/pr/301",
      headRefName: "claude/issue-130",
      reviewLabel: "agent:skim",
    });
    expect(created).toEqual([pullRequest]);
    expect(calls).toEqual(["label 301 agent:pr,agent:skim", "label 130 agent:in-progress"]);
  });

  test("labels everything else agent:read", () => {
    const { client, calls } = fakePullClient();

    expect(openAgentPr(client, owned, codeChange, () => {}).reviewLabel).toBe("agent:read");
    expect(calls).toEqual(["label 301 agent:pr,agent:read", "label 130 agent:in-progress"]);
  });

  test("labels a diff that touches a protected path agent:read even when it is only docs", () => {
    const { client, calls } = fakePullClient();

    openAgentPr(
      client,
      owned,
      [{ status: "modified", path: "tooling/agents/README.md" }],
      () => {},
    );
    expect(calls).toEqual(["label 301 agent:pr,agent:read", "label 130 agent:in-progress"]);
  });

  test("requires the body to close an issue, before opening anything", () => {
    const { client, created } = fakePullClient();

    expect(() =>
      openAgentPr(client, { ...pullRequest, body: "Relates to #130" }, docsChange, () => {}),
    ).toThrow("Closes #<issue-number>");
    expect(created).toEqual([]);
  });

  test("requires the body to close only its own issue, before opening anything", () => {
    const { client, created } = fakePullClient();

    expect(() =>
      openAgentPr(client, { ...owned, body: "Closes #130\nCloses #131" }, docsChange, () => {}),
    ).toThrow("exactly one issue");
    expect(created).toEqual([]);
  });

  test("refuses a diff that modifies or deletes an applied migration, but not a new one", () => {
    for (const status of ["modified", "deleted"] as const) {
      const { client, created } = fakePullClient();
      expect(() =>
        openAgentPr(
          client,
          owned,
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
        owned,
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

    expect(openAgentPr(client, owned, codeChange, () => {})).toEqual({
      status: "reused",
      ...existing,
      reviewLabel: "agent:read",
    });
    expect(created).toEqual([]);
    expect(calls).toEqual([
      "label 299 agent:pr,agent:read",
      "label 130 agent:in-progress",
      "unlabel 299 agent:skim",
    ]);
  });

  test("does not let the pull request's own verification record change its review label", () => {
    const existing = { number: 299, url: "https://github.com/pr/299", headRefName: "b" };
    const { client } = fakePullClient({ existing, existingLabels: ["agent:pr", "agent:skim"] });

    const withRecord = (path: string): ChangedFile[] => [...docsChange, { status: "added", path }];

    expect(
      openAgentPr(client, owned, withRecord("verifications/299.md"), () => {}).reviewLabel,
    ).toBe("agent:skim");
    expect(
      openAgentPr(client, owned, withRecord("verifications/298.md"), () => {}).reviewLabel,
    ).toBe("agent:read");
  });

  test("keeps a reused pull request's matching review label without removing anything", () => {
    const existing = { number: 299, url: "https://github.com/pr/299", headRefName: "b" };
    const { client, calls } = fakePullClient({
      existing,
      existingLabels: ["agent:pr", "agent:read"],
    });

    openAgentPr(client, owned, codeChange, () => {});
    expect(calls).toEqual(["label 299 agent:pr,agent:read", "label 130 agent:in-progress"]);
  });

  test("refuses to reuse an open pull request that closes a different issue, before any write", () => {
    const existing = { number: 299, url: "https://github.com/pr/299", headRefName: "b" };
    for (const existingBody of ["Closes #131", "No link", "Closes #130\nCloses #131"]) {
      const { client, created, calls } = fakePullClient({
        existing,
        existingLabels: ["agent:pr", "agent:skim"],
        existingBody,
      });

      expect(() => openAgentPr(client, owned, codeChange, () => {})).toThrow(
        "Refusing to reuse pull request #299: its body does not close exactly #130",
      );
      expect(created).toEqual([]);
      expect(calls).toEqual([]);
    }
  });

  test("creates the pull request when a rival take's losing marker came after this dispatch", () => {
    const { client, created } = fakePullClient({
      issue: { comments: [dispatchComment(1), dispatchComment(0.9)] },
    });

    expect(openAgentPr(client, owned, docsChange, () => {}).status).toBe("created");
    expect(created).toHaveLength(1);
  });

  test("reuses an open pull request without a noted dispatch, as a takeover session reruns it", () => {
    const existing = { number: 299, url: "https://github.com/pr/299", headRefName: "b" };
    const { client } = fakePullClient({ existing, issue: { labels: [], comments: [] } });

    expect(openAgentPr(client, pullRequest, codeChange, () => {}).status).toBe("reused");
  });

  test.each([
    { name: "without a noted dispatch", pull: pullRequest, issue: {}, error: "--dispatched-at" },
    {
      name: "after the issue was released and dispatched again",
      pull: { ...pullRequest, dispatchedAt: hoursAgo(DISPATCH_TIMEOUT_HOURS + 1) },
      issue: { comments: [dispatchComment(DISPATCH_TIMEOUT_HOURS + 1), dispatchComment(0.5)] },
      error: "no longer this session's",
    },
    {
      name: "after the dispatch was released",
      pull: owned,
      issue: { labels: [AGENT_LABELS.ready] },
      error: "no longer this session's",
    },
    {
      name: "for a closed issue",
      pull: owned,
      issue: { state: "closed" },
      error: "no longer this session's",
    },
  ])("refuses to create a pull request $name, before any write", ({ pull, issue, error }) => {
    const { client, created, calls } = fakePullClient({ issue });

    expect(() => openAgentPr(client, pull, docsChange, () => {})).toThrow(error);
    expect(created).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("reports an unlabeled pull request before rethrowing the labeling failure", () => {
    const warnings: string[] = [];
    const { client } = fakePullClient({ failLabel: true });

    expect(() => openAgentPr(client, owned, docsChange, (line) => warnings.push(line))).toThrow(
      "label failed",
    );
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

const noScoutPorts = (): never => {
  throw new Error("unexpected scout ports");
};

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
    scoutPorts: noScoutPorts,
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

    expect(takePr(client, 121, NOW, "t")).toEqual({ status: "taken", number: 121, dispatchedAt });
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

  describe("auto-merge step", () => {
    const DAY = 24 * HOUR;

    const checks = (names: string[]) =>
      names.map((name, index) => ({
        id: index + 1,
        name,
        status: "completed",
        conclusion: "success",
        completedAt: hoursAgo(4),
      }));

    const ALL_CHECKS = ["verify", "agent-policy", "CodeRabbit"];

    const skimPr = (number: number): FakeItem => ({
      number,
      isPullRequest: true,
      labels: [AGENT_LABELS.pr, AGENT_LABELS.skim],
      createdAt: new Date(NOW - 2 * DAY).toISOString(),
      // The session reported after the head commit and after CI finished.
      comments: [commentAgo(3, agentText("Ready for review."))],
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

    /** #301 qualifies, #302 qualifies and has auto-merge on, #303 lacks CodeRabbit and has it on. */
    const check = ({
      deskLabels,
      mergedSkim,
      apply = true,
      failReviews = false,
      failPull = null,
    }: {
      deskLabels: string[];
      mergedSkim: number;
      apply?: boolean;
      /** Makes every review read fail, as GitHub sometimes does. */
      failReviews?: boolean;
      /** Makes the pull request read of this number fail. */
      failPull?: number | null;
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
          301: { headSha: "sha301", committedAt: hoursAgo(5), checkRuns: checks(ALL_CHECKS) },
          302: {
            headSha: "sha302",
            committedAt: hoursAgo(5),
            checkRuns: checks(ALL_CHECKS),
            autoMerge: true,
          },
          303: {
            headSha: "sha303",
            committedAt: hoursAgo(5),
            checkRuns: checks(["verify", "agent-policy"]),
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
      const { notes } = JSON.parse(
        runQueueCommand(parseQueueArgs(["check", ...(apply ? ["--apply"] : [])]), {
          client,
          now: () => NOW,
          readFile: () => "",
          changedFiles: () => [],
          warn: () => {},
          scoutPorts: noScoutPorts,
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

    test("with the label and the gate passed, turns on what qualifies and off what stopped", () => {
      expect(check({ deskLabels: [AGENT_LABELS.autoMerge], mergedSkim: 10 })).toEqual({
        notes: [
          "auto-merge on #301",
          "auto-merge off #303: CodeRabbit did not pass on the head commit",
        ],
        writes: ["auto-merge on 301", "auto-merge off 303"],
      });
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
          "auto-merge on #301",
          "auto-merge #302 failed: GitHub is down",
          "auto-merge off #303: CodeRabbit did not pass on the head commit",
        ],
        writes: ["auto-merge on 301", "auto-merge off 302", "auto-merge off 303"],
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

    test("holds a pull request until its session reports after CI finished", () => {
      const { client, writes } = fakeRepository([skimPr(301)], {
        301: {
          headSha: "sha301",
          committedAt: hoursAgo(5),
          checkRuns: checks(ALL_CHECKS).map((run) => ({ ...run, completedAt: hoursAgo(2) })),
        },
      });
      expect(applyAutoMerge(client, { apply: true, blockedBy: null })).toEqual([]);
      expect(writes).toEqual([]);
    });

    test("without apply, reports the same changes and writes nothing", () => {
      const dry = check({ deskLabels: [AGENT_LABELS.autoMerge], mergedSkim: 10, apply: false });
      expect(dry.notes).toContain("auto-merge on #301");
      expect(dry.writes).toEqual([]);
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
    const report = JSON.parse(
      runQueueCommand(parseQueueArgs(["desk", ...(apply ? ["--apply"] : [])]), {
        client: repository.client,
        now: () => NOW,
        readFile: () => "",
        changedFiles: () => [],
        warn: () => {},
        scoutPorts: noScoutPorts,
      }),
    ) as {
      applied: boolean;
      pilotStartedAt: string;
      needsAnswer: unknown[];
      readyToMerge: { skim: unknown[]; read: unknown[] };
      recentlyRejected: unknown[];
      measures: Array<{ id: string; value: string; result: string }>;
      unreadablePrs: unknown[];
      duplicates: number[];
      desk: { number: number | null; action: string };
      pin?: string;
      body: string;
    };
    return { ...repository, report };
  };

  const measure = (report: ReturnType<typeof run>["report"], id: string) =>
    report.measures.find((entry) => entry.id === id);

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

    const report = JSON.parse(
      runQueueCommand(parseQueueArgs(["desk"]), {
        client: reading,
        now: () => NOW,
        readFile: () => "",
        changedFiles: () => [],
        warn: () => {},
        scoutPorts: noScoutPorts,
      }),
    ) as ReturnType<typeof run>["report"] & { gatePassed: boolean };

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

    const report = JSON.parse(
      runQueueCommand(parseQueueArgs(["desk"]), {
        client: failing,
        now: () => NOW,
        readFile: () => "",
        changedFiles: () => [],
        warn: () => {},
        scoutPorts: noScoutPorts,
      }),
    ) as { body: string; unreadablePrs: unknown[] };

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

    const deps = (api: GitHubRestClient) => ({
      client: api,
      now: () => NOW,
      readFile: () => "",
      changedFiles: () => [],
      warn: () => {},
      scoutPorts: noScoutPorts,
    });

    expect(() =>
      runQueueCommand(
        parseQueueArgs(["desk"]),
        deps(
          guarded({
            ...client,
            listOpenIssues: () => {
              throw new Error("HTTP 502");
            },
          }),
        ),
      ),
    ).toThrow("HTTP 502");
    expect(() =>
      runQueueCommand(
        parseQueueArgs(["desk", "--apply"]),
        deps(
          guarded({
            ...client,
            updateIssueBody: () => {
              throw new Error("HTTP 403");
            },
          }),
        ),
      ),
    ).toThrow("HTTP 403");
  });
});
