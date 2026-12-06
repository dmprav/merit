import { AGENT_LABELS, withAgentFooter } from "../../../verification/agent-policy.ts";
import type { GitHubRestClient, IssueComment } from "../../github.ts";
import { SCOUT_STATE_ISSUE_NUMBER } from "../../scout/state-marker.ts";
import { formatDispatchComment } from "../dispatch-state.ts";

export const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
export const HOUR = 60 * 60 * 1000;

export const hoursAgo = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

export const proposalBody = (paths: string[]) =>
  `Brief.\n\n<!-- merit-proposal: ${JSON.stringify({ paths, kind: "pr" })} -->`;

let commentIds = 0;

/** A comment that arrived `hours` ago; the maintainer's unless told otherwise. */
export const commentAgo = (
  hours: number,
  body: string,
  fields: Partial<
    Pick<IssueComment, "authorAssociation" | "isBot" | "authorLogin" | "updatedAt">
  > = {},
): IssueComment => {
  commentIds += 1;
  return {
    id: commentIds,
    authorAssociation: "OWNER",
    body,
    createdAt: hoursAgo(hours),
    isBot: false,
    ...fields,
  };
};

export const dispatchComment = (hours: number, authorAssociation = "OWNER"): IssueComment =>
  commentAgo(hours, formatDispatchComment(NOW - hours * HOUR), { authorAssociation });

/** Text an agent wrote, with its footer, under the maintainer's own login. */
export const agentText = (text: string) => withAgentFooter(text);

/** One issue or pull request the fake repository holds. */
export type FakeItem = {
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

export type FakePull = {
  baseRefName?: string;
  headSha?: string;
  draft?: boolean;
  mergeable?: boolean | null;
  headRefName?: string;
  mergedAt?: string | null;
  closedAt?: string | null;
  committedAt?: string;
  checkRuns?: ReturnType<GitHubRestClient["listCommitChecks"]>["checkRuns"];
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
export const fakeRepository = (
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
    baseRefName: "main",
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
        baseRefName: data.baseRefName,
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
    squashMerge: (number, sha) => {
      writes.push(`auto-merge squash ${number} ${sha}`);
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
export const guarded = (client: Partial<GitHubRestClient>): GitHubRestClient =>
  new Proxy(client, {
    get: (target, name) => {
      const operation: unknown = Reflect.get(target, name);
      if (typeof operation !== "function") {
        throw new Error(`unexpected GitHub call: ${String(name)}`);
      }
      return operation;
    },
  }) as GitHubRestClient;

export const ready = (number: number, extra: Partial<FakeItem> = {}): FakeItem => ({
  number,
  labels: [AGENT_LABELS.ready],
  ...extra,
});
