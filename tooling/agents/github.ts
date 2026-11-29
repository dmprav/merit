import { execFileSync } from "node:child_process";

import { z } from "zod";

import { runGit } from "../git.ts";
import type { AgentLabel, IssueCommentRecord } from "../verification/agent-policy.ts";

/** Runs `gh` with the given arguments and returns its standard output. */
export type GhExec = (args: readonly string[]) => string;

type ExecFile = (
  file: string,
  args: readonly string[],
  options: { cwd: string; encoding: "utf8"; maxBuffer: number },
) => string;

/** How a client resolves its repository from the environment and spawns `gh`; tests replace both. */
type GhProcess = { env?: NodeJS.ProcessEnv; execFile?: ExecFile };

/** Paginated REST requests ask for GitHub's largest page; `gh api --paginate` follows every page. */
const REST_PAGE_SIZE = 100;

/** GitHub's pull request files endpoint lists at most this many files, however many pages it serves. */
export const MAX_LISTED_PULL_FILES = 3000;

/** Paginated responses with long issue bodies exceed Node's 1 MiB default output buffer. */
const GH_MAX_BUFFER_BYTES = 32 * 1024 * 1024;

/** Creates a `gh` runner in `repoRoot` that uses the environment's own `GH_TOKEN` or `gh auth` login. */
export const createGhExec = ({
  repoRoot,
  execFile = execFileSync,
}: {
  repoRoot: string;
  execFile?: ExecFile;
}): GhExec => {
  const options = { cwd: repoRoot, encoding: "utf8", maxBuffer: GH_MAX_BUFFER_BYTES } as const;
  return (args) => execFile("gh", args, options);
};

export type RepoIdentity = {
  owner: string;
  name: string;
};

/** Every REST request names this host, so neither `GH_HOST` nor `gh`'s default can redirect it. */
const GITHUB_HOST = "github.com";

const ownerAndName = (match: RegExpExecArray | null): RepoIdentity | null =>
  match?.[1] && match[2] ? { owner: match[1], name: match[2] } : null;

/** Parses owner/repo from a github.com HTTPS or SSH URL. */
const parseGitHubDotComUrl = (url: string): RepoIdentity | null =>
  ownerAndName(/^git@github\.com:([^/]+)\/([^/]+)$/i.exec(url)) ??
  ownerAndName(/^https?:\/\/(?:[^@]+@)?github\.com\/([^/]+)\/([^/]+)$/i.exec(url));

/**
 * Parses GitHub owner/repo from a git remote without invoking GraphQL: a github.com HTTPS or SSH
 * URL, or the cloud session's proxy URL for this checkout's own origin.
 */
export const parseGitHubRemote = (remoteUrl: string): RepoIdentity | null => {
  const trimmed = remoteUrl.trim().replace(/\.git$/, "");
  return (
    parseGitHubDotComUrl(trimmed) ??
    ownerAndName(/^https?:\/\/[^/]+\/git\/([^/]+)\/([^/]+)$/.exec(trimmed))
  );
};

/**
 * Parses `[github.com/]OWNER/REPO` (the `GH_REPO` format) or a github.com remote URL. Requests carry
 * no host, so `gh` sends them to github.com; a spec naming another host is rejected rather than
 * silently pointed at a same-named github.com repository.
 */
const parseGitHubRepoSpec = (spec: string): RepoIdentity | null => {
  const trimmed = spec.trim().replace(/\.git$/, "");
  // Only github.com URLs: a proxy-shaped URL could name any host, which requests would then ignore.
  const fromUrl = parseGitHubDotComUrl(trimmed);
  if (fromUrl) {
    return fromUrl;
  }
  const segments = trimmed.split("/");
  const isRepoPath =
    (segments.length === 2 || segments.length === 3) &&
    segments.every((segment) => segment.length > 0 && !/[\s:]/.test(segment));
  const onGitHubDotCom = segments.length === 2 || segments[0]?.toLowerCase() === "github.com";
  const [owner, name] = segments.slice(-2);
  return isRepoPath && onGitHubDotCom && owner && name ? { owner, name } : null;
};

const repoFromOrigin = (repoRoot: string): RepoIdentity => {
  const remoteUrl = runGit(repoRoot, ["remote", "get-url", "origin"]).trim();
  const parsed = parseGitHubRemote(remoteUrl);
  if (!parsed) {
    throw new Error(`Could not determine GitHub owner/repo from origin remote "${remoteUrl}".`);
  }
  return parsed;
};

/**
 * Reads the repository the way `gh` does: `GH_REPO` first, then `GITHUB_REPOSITORY` in Actions,
 * otherwise the `origin` remote.
 */
export const resolveRepoIdentity = (
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): RepoIdentity => {
  const ghRepo = env.GH_REPO?.trim();
  if (ghRepo) {
    const parsed = parseGitHubRepoSpec(ghRepo);
    if (!parsed) {
      throw new Error(
        `Invalid GH_REPO "${ghRepo}"; expected [github.com/]OWNER/REPO (only github.com repositories are supported).`,
      );
    }
    return parsed;
  }
  const [owner, name] =
    env.GITHUB_REPOSITORY?.trim()
      .match(/^([^/\s]+)\/([^/\s]+)$/)
      ?.slice(1) ?? [];
  return owner && name ? { owner, name } : repoFromOrigin(repoRoot);
};

/** An issue or pull request comment with the identity needed to find and edit it later. */
type RestIssueCommentEntry = {
  id: number;
  body: string;
  authorLogin: string | null;
};

export type RestCheckRun = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  /** When the run completed; absent or null while it is still running. */
  completedAt?: string | null;
};

export type RestCommitStatus = {
  context: string;
  state: string;
};

export type RestPullReviewComment = {
  id: number;
  in_reply_to_id?: number | null;
  path: string;
  line?: number | null;
  original_line?: number | null;
  author_association: string;
  user: { login: string } | null;
  /** Whether a bot wrote the comment. */
  isBot: boolean;
  body: string;
  created_at: string;
};

export type RestPullReview = {
  /** The review's summary text, empty when the reviewer wrote only inline comments. */
  body: string;
  /** The review's verdict: `COMMENTED`, `APPROVED`, `CHANGES_REQUESTED`, `DISMISSED`, or `PENDING`. */
  state: string;
  /** The reviewer's relation to the repository, such as `OWNER` or `NONE`. */
  authorAssociation: string;
  /** Whether a bot wrote the review. */
  isBot: boolean;
  /** When the review was submitted, or null while it is still pending. */
  submittedAt: string | null;
};

/** An issue or pull request comment with its id, when it arrived, and whether a bot wrote it. */
export type IssueComment = IssueCommentRecord & {
  id: number;
  createdAt: string;
  isBot: boolean;
};

type RestIssue = {
  number: number;
  state: string;
  title: string;
  body: string;
  labels: string[];
  commentCount: number;
  isPullRequest: boolean;
  /** Why the issue last changed state: `reopened` after a reopen. */
  stateReason?: string | null;
  /** When the issue or pull request was opened; empty when GitHub's response carries none. */
  createdAt: string;
  /** When it was closed, or null while open. */
  closedAt: string | null;
  /** When a pull request merged, or null for an issue or a pull request that has not merged. */
  mergedAt: string | null;
};

type RestPull = {
  number: number;
  title: string;
  body: string;
  state: string;
  mergedAt: string | null;
  closedAt: string | null;
  /** A draft cannot merge until it is marked ready for review. */
  draft: boolean;
  /** GitHub computes this lazily: `null` until it has checked the PR against its base. */
  mergeable: boolean | null;
  labels: string[];
  headRefName: string;
  headSha: string;
};

type RestOpenedPull = {
  number: number;
  url: string;
  headRefName: string;
};

const restLabelSchema = z.object({ name: z.string() });

const restCommentSchema = z.object({
  body: z.string().nullable().default(""),
  author_association: z.string().default(""),
  created_at: z.string().default(""),
  user: z.object({ login: z.string(), type: z.string().optional() }).nullable().default(null),
});

/** Whether a bot wrote it: GitHub types the user `Bot`, and an app's login ends in `[bot]`. */
const isBotUser = (user: { login: string; type?: string | undefined } | null): boolean =>
  user?.type === "Bot" || (user?.login.endsWith("[bot]") ?? false);

const restIssueCommentSchema = restCommentSchema.extend({
  id: z.number(),
  created_at: z.string(),
});

const toIssueComment = (comment: z.output<typeof restIssueCommentSchema>): IssueComment => ({
  id: comment.id,
  body: comment.body ?? "",
  authorAssociation: comment.author_association,
  createdAt: comment.created_at,
  isBot: isBotUser(comment.user),
});

const restCommentEntrySchema = z.object({
  id: z.number(),
  body: z.string().nullable().default(""),
  user: z.object({ login: z.string() }).nullable().default(null),
});

const restCreatedCommentSchema = z.object({ id: z.number() });

const restIssueSchema = z.object({
  number: z.number(),
  state: z.string(),
  title: z.string(),
  body: z.string().nullable().default(""),
  labels: z.array(restLabelSchema),
  comments: z.number().default(0),
  pull_request: z.object({ merged_at: z.string().nullable().default(null) }).optional(),
  state_reason: z.string().nullable().optional(),
  created_at: z.string().default(""),
  closed_at: z.string().nullable().default(null),
});

const restPullSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullable().default(""),
  state: z.string(),
  merged_at: z.string().nullable().default(null),
  closed_at: z.string().nullable().default(null),
  draft: z.boolean().default(false),
  mergeable: z.boolean().nullable().default(null),
  labels: z.array(restLabelSchema),
  head: z.object({
    ref: z.string(),
    sha: z.string(),
  }),
});

const restCheckRunsPageSchema = z.object({
  check_runs: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      completed_at: z.string().nullable().default(null),
    }),
  ),
});

const restCommitStatusPageSchema = z.object({
  statuses: z.array(
    z.object({
      context: z.string(),
      state: z.string(),
    }),
  ),
});

const restPullReviewCommentSchema = z.object({
  id: z.number(),
  in_reply_to_id: z.number().nullable().optional(),
  path: z.string(),
  line: z.number().nullable().optional(),
  original_line: z.number().nullable().optional(),
  author_association: z.string().default(""),
  user: z.object({ login: z.string(), type: z.string().optional() }).nullable(),
  body: z.string(),
  created_at: z.string(),
});

const restPullReviewSchema = z.object({
  body: z.string().nullable().default(""),
  state: z.string().default("COMMENTED"),
  author_association: z.string().default(""),
  submitted_at: z.string().nullable().default(null),
  user: z.object({ login: z.string(), type: z.string().optional() }).nullable().default(null),
});

const restPullFileSchema = z.object({
  filename: z.string(),
  previous_filename: z.string().optional(),
});

const restCommitSchema = z.object({
  commit: z.object({ committer: z.object({ date: z.string() }) }),
});

const restOpenedPullSchema = z.object({
  number: z.number(),
  html_url: z.string(),
  head: z.object({ ref: z.string() }),
});

const labelNames = (labels: ReadonlyArray<{ name: string }>) => labels.map((label) => label.name);

const toRestIssue = (issue: z.output<typeof restIssueSchema>): RestIssue => ({
  number: issue.number,
  state: issue.state,
  title: issue.title,
  body: issue.body ?? "",
  labels: labelNames(issue.labels),
  commentCount: issue.comments,
  isPullRequest: issue.pull_request !== undefined,
  stateReason: issue.state_reason ?? null,
  createdAt: issue.created_at,
  closedAt: issue.closed_at,
  mergedAt: issue.pull_request?.merged_at ?? null,
});

const toOpenedPull = (pr: z.output<typeof restOpenedPullSchema>): RestOpenedPull => ({
  number: pr.number,
  url: pr.html_url,
  headRefName: pr.head.ref,
});

const toRestPull = (pr: z.output<typeof restPullSchema>): RestPull => ({
  number: pr.number,
  title: pr.title,
  body: pr.body ?? "",
  state: pr.state,
  mergedAt: pr.merged_at,
  closedAt: pr.closed_at,
  draft: pr.draft,
  mergeable: pr.mergeable,
  labels: labelNames(pr.labels),
  headRefName: pr.head.ref,
  headSha: pr.head.sha,
});

/** The repository and the `gh api` requests every REST operation builds on. */
type RestContext = {
  /** The repository, resolved on first use so a client can be built before it is needed. */
  repo: () => RepoIdentity;
  /** Prefixes `path` with the repository's `repos/<owner>/<name>` endpoint. */
  endpoint: (path: string) => string;
  /** Runs one request and returns its parsed JSON, or null for an empty response. */
  api: (args: readonly string[]) => unknown;
  /** Fetches every page of `endpoint`, validating each page against `pageSchema`. */
  paginate: <T extends z.ZodType>(endpoint: string, pageSchema: T) => z.output<T>[];
  /** Sends `fields` as `-f` form fields to `endpoint` with the given method. */
  send: (
    method: "POST" | "PATCH" | "DELETE",
    endpoint: string,
    fields?: readonly string[],
  ) => unknown;
};

const createRestContext = (resolveRepo: () => RepoIdentity, exec: GhExec): RestContext => {
  let resolved: RepoIdentity | undefined;

  const repo = () => (resolved ??= resolveRepo());

  const api = (args: readonly string[]): unknown => {
    const raw = exec(["api", "--hostname", GITHUB_HOST, ...args]);
    return raw.trim() ? JSON.parse(raw) : null;
  };

  return {
    repo,
    endpoint: (path) => `repos/${repo().owner}/${repo().name}/${path}`,
    api,
    paginate: (endpoint, pageSchema) =>
      z.array(pageSchema).parse(api(["--paginate", "--slurp", endpoint])),
    send: (method, endpoint, fields = []) =>
      api([endpoint, "-X", method, ...fields.flatMap((field) => ["-f", field])]),
  };
};

type IssueState = "open" | "closed";

/** Whether a failed `gh api` call was answered HTTP 404, as its error output reports. */
const isNotFound = (error: unknown): boolean => {
  const stderr = error instanceof Error && "stderr" in error ? error.stderr : undefined;
  // The error's message repeats the command line, which may itself contain "404" in a path.
  const output = typeof stderr === "string" && stderr ? stderr : String(error);
  return /\(HTTP 404\)|HTTP 404\b/.test(output);
};

/**
 * Lists issues and pull requests in `state`, optionally only those carrying `label` and only those
 * updated at or after `since` (an ISO timestamp).
 */
const listRestIssues = (
  { endpoint, paginate }: RestContext,
  { state, label, since }: { state: IssueState; label?: AgentLabel; since?: string },
): RestIssue[] => {
  const query = new URLSearchParams({ state, per_page: String(REST_PAGE_SIZE) });
  if (label) {
    query.set("labels", label);
  }
  if (since) {
    query.set("since", since);
  }
  return paginate(endpoint(`issues?${query.toString()}`), z.array(restIssueSchema)).flatMap(
    (page) => page.map(toRestIssue),
  );
};

const getRestIssue = ({ endpoint, api }: RestContext, number: number): RestIssue =>
  toRestIssue(restIssueSchema.parse(api([endpoint(`issues/${number}`)])));

const listRestIssueComments = (
  { endpoint, paginate }: RestContext,
  number: number,
): IssueComment[] =>
  paginate(
    endpoint(`issues/${number}/comments?per_page=${REST_PAGE_SIZE}`),
    z.array(restIssueCommentSchema),
  )
    .flat()
    .map(toIssueComment);

const listRestIssueCommentEntries = (
  { endpoint, paginate }: RestContext,
  number: number,
): RestIssueCommentEntry[] =>
  paginate(
    endpoint(`issues/${number}/comments?per_page=${REST_PAGE_SIZE}`),
    z.array(restCommentEntrySchema),
  )
    .flat()
    .map((comment) => ({
      id: comment.id,
      body: comment.body ?? "",
      authorLogin: comment.user?.login ?? null,
    }));

const restCreatedIssueSchema = z.object({
  number: z.number(),
  html_url: z.string(),
  labels: z.array(restLabelSchema).default([]),
});

/** Returns any requested labels missing from GitHub's created-issue response (case-insensitive). */
const findMissingAppliedLabels = (
  requestedLabels: readonly string[],
  appliedLabels: readonly { name: string }[],
): string[] => {
  const applied = new Set(appliedLabels.map((label) => label.name.toLowerCase()));
  return requestedLabels.filter((label) => !applied.has(label.toLowerCase()));
};

/** Files an issue and returns its number and URL, failing when GitHub drops a requested label. */
const createRestIssue = (
  { endpoint, send }: RestContext,
  { title, body, labels }: { title: string; body: string; labels: readonly string[] },
): { number: number; url: string } => {
  const created = restCreatedIssueSchema.parse(
    send("POST", endpoint("issues"), [
      `title=${title}`,
      `body=${body}`,
      ...labels.map((label) => `labels[]=${label}`),
    ]),
  );
  const missingLabels = findMissingAppliedLabels(labels, created.labels);
  if (missingLabels.length > 0) {
    throw new Error(
      `Issue created at ${created.html_url}, but GitHub did not apply requested label(s): ${missingLabels.join(", ")}. Check token permissions and apply the missing labels manually.`,
    );
  }
  return { number: created.number, url: created.html_url };
};

const restIssueOperations = (context: RestContext) => ({
  getIssue: (number: number): RestIssue => getRestIssue(context, number),

  /** Lists open issues and pull requests carrying `label`; pull requests have `isPullRequest`. */
  listOpenIssues: (label: AgentLabel): RestIssue[] =>
    listRestIssues(context, { state: "open", label }),

  /** Lists closed issues and pull requests carrying `label` that were updated at or after `since`. */
  listClosedIssues: (label: AgentLabel, since: string): RestIssue[] =>
    listRestIssues(context, { state: "closed", label, since }),

  listIssueComments: (number: number): IssueComment[] => listRestIssueComments(context, number),

  /** Lists every comment on an issue or pull request, oldest first, with its id and author. */
  listIssueCommentEntries: (number: number): RestIssueCommentEntry[] =>
    listRestIssueCommentEntries(context, number),

  /** Posts a comment and returns its id, or undefined when GitHub's response carries none. */
  postIssueComment: (number: number, body: string): number | undefined =>
    restCreatedCommentSchema.safeParse(
      context.send("POST", context.endpoint(`issues/${number}/comments`), [`body=${body}`]),
    ).data?.id,

  updateIssueComment: (commentId: number, body: string) => {
    context.send("PATCH", context.endpoint(`issues/comments/${commentId}`), [`body=${body}`]);
  },

  addLabels: (number: number, labels: readonly AgentLabel[]) => {
    context.send(
      "POST",
      context.endpoint(`issues/${number}/labels`),
      labels.map((label) => `labels[]=${label}`),
    );
  },

  /** Removes a label; one the issue no longer carries is already removed, so a 404 is not an error. */
  removeLabel: (number: number, label: AgentLabel) => {
    try {
      context.send(
        "DELETE",
        context.endpoint(`issues/${number}/labels/${encodeURIComponent(label)}`),
      );
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  },

  /** Files an issue and returns its number and URL, failing when GitHub drops a requested label. */
  createIssue: (issue: {
    title: string;
    body: string;
    labels: readonly AgentLabel[];
  }): { number: number; url: string } => createRestIssue(context, issue),

  /** Replaces an issue's body. */
  updateIssueBody: (number: number, body: string) => {
    context.send("PATCH", context.endpoint(`issues/${number}`), [`body=${body}`]);
  },

  /** Closes an issue as not planned, the reason GitHub shows for a rejected request. */
  closeIssueAsNotPlanned: (number: number) => {
    context.send("PATCH", context.endpoint(`issues/${number}`), [
      "state=closed",
      "state_reason=not_planned",
    ]);
  },
});

const restPullOperations = ({ repo, endpoint, api, paginate, send }: RestContext) => ({
  getPull: (number: number): RestPull =>
    toRestPull(restPullSchema.parse(api([endpoint(`pulls/${number}`)]))),

  listReviewComments: (prNumber: number): RestPullReviewComment[] =>
    paginate(
      endpoint(`pulls/${prNumber}/comments?per_page=${REST_PAGE_SIZE}`),
      z.array(restPullReviewCommentSchema),
    )
      .flat()
      .map(({ user, ...comment }) => ({
        ...comment,
        user: user && { login: user.login },
        isBot: isBotUser(user),
      })),

  /** Lists every open pull request, labeled or not. */
  listOpenPulls: (): RestPull[] =>
    paginate(endpoint(`pulls?state=open&per_page=${REST_PAGE_SIZE}`), z.array(restPullSchema))
      .flat()
      .map(toRestPull),

  /** Returns the first open pull request from `head` into `base`, if any. */
  findOpenPull: ({ head, base }: { head: string; base: string }) =>
    z
      .array(restOpenedPullSchema)
      .parse(
        api([
          endpoint(
            `pulls?state=open&head=${encodeURIComponent(`${repo().owner}:${head}`)}&base=${encodeURIComponent(base)}&per_page=10`,
          ),
        ]),
      )
      .map(toOpenedPull)[0] ?? null,

  createPull: (pull: { title: string; head: string; base: string; body: string }) =>
    toOpenedPull(
      restOpenedPullSchema.parse(
        send("POST", endpoint("pulls"), [
          `title=${pull.title}`,
          `head=${pull.head}`,
          `base=${pull.base}`,
          `body=${pull.body}`,
        ]),
      ),
    ),

  /** Lists the submitted reviews of a pull request; a review still pending has no `submittedAt`. */
  listReviews: (prNumber: number): RestPullReview[] =>
    paginate(
      endpoint(`pulls/${prNumber}/reviews?per_page=${REST_PAGE_SIZE}`),
      z.array(restPullReviewSchema),
    )
      .flat()
      .map((review) => ({
        body: review.body ?? "",
        state: review.state,
        authorAssociation: review.author_association,
        isBot: isBotUser(review.user),
        submittedAt: review.submitted_at,
      })),

  /**
   * Lists the paths a pull request changes, including the old path of each renamed file, or null
   * when it reaches `MAX_LISTED_PULL_FILES`: GitHub then leaves files out, so the paths are unknown.
   */
  listPullFiles: (prNumber: number): string[] | null => {
    const files = paginate(
      endpoint(`pulls/${prNumber}/files?per_page=${REST_PAGE_SIZE}`),
      z.array(restPullFileSchema),
    ).flat();
    return files.length >= MAX_LISTED_PULL_FILES
      ? null
      : files.flatMap((file) =>
          file.previous_filename ? [file.filename, file.previous_filename] : [file.filename],
        );
  },
});

const restCheckOperations = ({ endpoint, api, paginate }: RestContext) => ({
  /** Lists every check run and commit status reported for `sha`, including superseded reruns. */
  listCommitChecks: (sha: string): { checkRuns: RestCheckRun[]; statuses: RestCommitStatus[] } => ({
    checkRuns: paginate(
      endpoint(`commits/${sha}/check-runs?per_page=${REST_PAGE_SIZE}`),
      restCheckRunsPageSchema,
    ).flatMap((page) =>
      page.check_runs.map(({ completed_at: completedAt, ...run }) => ({ ...run, completedAt })),
    ),
    statuses: paginate(
      endpoint(`commits/${sha}/status?per_page=${REST_PAGE_SIZE}`),
      restCommitStatusPageSchema,
    ).flatMap((page) => page.statuses),
  }),

  /** The date a commit was committed, as an ISO timestamp. */
  getCommitDate: (sha: string): string =>
    restCommitSchema.parse(api([endpoint(`commits/${sha}`)])).commit.committer.date,
});

/** How a client finds its repository and runs `gh`; tests replace any of them. */
type ClientOptions = GhProcess & {
  repoRoot: string;
  /** Defaults to `GH_REPO`, `GITHUB_REPOSITORY`, or the `origin` remote, read on first request. */
  repo?: RepoIdentity;
  exec?: GhExec;
};

const createClientContext = ({ repoRoot, repo, env, execFile, exec }: ClientOptions): RestContext =>
  createRestContext(
    () => repo ?? resolveRepoIdentity(repoRoot, env),
    exec ?? createGhExec({ repoRoot, execFile }),
  );

/**
 * Reads and writes issues and pull requests through the GitHub REST API with ambient credentials.
 * Every request is a `gh api` call to a REST path, because the Claude Code cloud proxy rejects the
 * GraphQL requests that `gh issue` and `gh pr` make.
 */
export type GitHubRestClient = ReturnType<typeof createGitHubRestClient>;

export const createGitHubRestClient = (options: ClientOptions) => {
  const context = createClientContext(options);
  return {
    ...restIssueOperations(context),
    ...restPullOperations(context),
    ...restCheckOperations(context),
  };
};

export type IssueListItem = {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
  body: string;
  labels: string[];
  comments: IssueCommentRecord[];
};

export type IssueListQuery = {
  state: IssueState;
  label?: AgentLabel;
  /** Also fetches the comments of each issue that has any, which the issue list leaves out. */
  withComments?: boolean;
};

const upperCaseState = (state: string): "OPEN" | "CLOSED" =>
  state.toUpperCase() === "CLOSED" ? "CLOSED" : "OPEN";

const listIssuesOnly = (
  context: RestContext,
  { state, label, withComments = false }: IssueListQuery,
): IssueListItem[] =>
  listRestIssues(context, { state, label })
    .filter((issue) => !issue.isPullRequest)
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      state: upperCaseState(issue.state),
      body: issue.body,
      labels: issue.labels,
      comments:
        withComments && issue.commentCount > 0
          ? listRestIssueComments(context, issue.number).map(({ body, authorAssociation }) => ({
              body,
              authorAssociation,
            }))
          : [],
    }));

/** Reads and files issues for scout and proposal runs through the GitHub REST API. */
export type GitHubIssueClient = ReturnType<typeof createGitHubIssueClient>;

export const createGitHubIssueClient = (options: ClientOptions) => {
  const context = createClientContext(options);
  return {
    /** Lists every issue in `state`, optionally only those carrying `label`; never pull requests. */
    listIssues: (query: IssueListQuery): IssueListItem[] => listIssuesOnly(context, query),

    viewIssue: (number: number) => {
      const issue = getRestIssue(context, number);
      return {
        number: issue.number,
        state: issue.state.toUpperCase(),
        title: issue.title,
        body: issue.body,
      };
    },

    createIssue: (issue: { title: string; body: string; labels: readonly string[] }): string =>
      createRestIssue(context, issue).url,
  };
};

/** A GitHub branch's head commit and the files a state store reads from it. */
export type GitHubGitDataClient = ReturnType<typeof createGitHubGitDataClient>;

const restRefSchema = z.object({ object: z.object({ sha: z.string() }) });
const restShaSchema = z.object({ sha: z.string() });
const restCompareSchema = z.object({ status: z.string() });
const restFileContentSchema = z.object({ content: z.string(), encoding: z.literal("base64") });

/** The message and output of a failed `gh` call, where GitHub's error text appears. */
const failureTextOf = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return "";
  }
  const stderr = "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
  const stdout = "stdout" in error && typeof error.stdout === "string" ? error.stdout : "";
  return [error.message, stderr, stdout].join("\n");
};

/** The HTTP status `gh api` reports on stderr, such as `gh: Not Found (HTTP 404)`, or undefined. */
const httpStatusOf = (error: unknown): number | undefined => {
  const text = failureTextOf(error);
  const status = /\(HTTP (\d{3})\)/.exec(text)?.[1] ?? /\bHTTP (\d{3})\b/.exec(text)?.[1];
  return status === undefined ? undefined : Number(status);
};

/** Runs `request`, answering null when GitHub reports 404 and rethrowing every other failure. */
const nullOnNotFound = <T>(request: () => T): T | null => {
  try {
    return request();
  } catch (error) {
    if (httpStatusOf(error) === 404) {
      return null;
    }
    throw error;
  }
};

/**
 * Runs `request`, answering false only when GitHub refuses it with a 422 whose message matches
 * `race`. GitHub also answers 422 for validation and abuse limits, and those are rethrown so a
 * caller never mistakes them for another writer having moved the branch.
 */
const falseOnRace = (request: () => unknown, race: RegExp): boolean => {
  try {
    request();
    return true;
  } catch (error) {
    if (httpStatusOf(error) === 422 && race.test(failureTextOf(error))) {
      return false;
    }
    throw error;
  }
};

/** GitHub's 422 message when a ref to create is already there. */
const REF_EXISTS = /reference already exists/i;
/** GitHub's 422 message when an unforced ref update would not fast-forward. */
const NOT_FAST_FORWARD = /not a fast[ -]forward/i;

const MODE_FILE = "100644";

/**
 * Reads and moves one branch through the REST Git Data API. A branch update is never forced, so
 * GitHub accepts it only as a fast-forward of the branch's current head: the compare-and-swap that
 * lets a writer detect that someone else committed after it read.
 */
export const createGitHubGitDataClient = (options: ClientOptions) => {
  const { endpoint, api, send } = createClientContext(options);

  const refEndpoint = (branch: string) => endpoint(`git/refs/heads/${branch}`);

  return {
    /** The head commit sha of `branch`, or null when the branch does not exist. */
    getBranchHead: (branch: string): string | null => {
      const ref = nullOnNotFound(() => api([endpoint(`git/ref/heads/${branch}`)]));
      return ref === null ? null : restRefSchema.parse(ref).object.sha;
    },

    /** The text of `path` at `commitSha`, or null when the commit has no such file. */
    readFileAtCommit: ({ path, commitSha }: { path: string; commitSha: string }): string | null => {
      const file = nullOnNotFound(() => api([endpoint(`contents/${path}?ref=${commitSha}`)]));
      return file === null
        ? null
        : Buffer.from(restFileContentSchema.parse(file).content, "base64").toString("utf8");
    },

    /** Commits a tree holding only `path` with `content`, on `parent` or as a root commit. */
    createCommitWithFile: ({
      path,
      content,
      message,
      parent,
    }: {
      path: string;
      content: string;
      message: string;
      parent: string | null;
    }): string => {
      const blob = restShaSchema.parse(
        send("POST", endpoint("git/blobs"), [`content=${content}`, "encoding=utf-8"]),
      );
      const tree = restShaSchema.parse(
        send("POST", endpoint("git/trees"), [
          `tree[][path]=${path}`,
          `tree[][mode]=${MODE_FILE}`,
          "tree[][type]=blob",
          `tree[][sha]=${blob.sha}`,
        ]),
      );
      return restShaSchema.parse(
        send("POST", endpoint("git/commits"), [
          `message=${message}`,
          `tree=${tree.sha}`,
          ...(parent === null ? [] : [`parents[]=${parent}`]),
        ]),
      ).sha;
    },

    /** Whether `descendant` is `ancestor` or has it in its history, by GitHub's compare of the two. */
    isAncestor: ({ ancestor, descendant }: { ancestor: string; descendant: string }): boolean => {
      const { status } = restCompareSchema.parse(
        api([endpoint(`compare/${ancestor}...${descendant}`)]),
      );
      return status === "identical" || status === "ahead";
    },

    /** Points a new `branch` at `commitSha`; "exists" when another writer created it first. */
    createBranch: (branch: string, commitSha: string): "created" | "exists" =>
      falseOnRace(
        () => send("POST", endpoint("git/refs"), [`ref=refs/heads/${branch}`, `sha=${commitSha}`]),
        REF_EXISTS,
      )
        ? "created"
        : "exists",

    /** Moves `branch` to `commitSha`, refused ("rejected") unless that is a fast-forward of its head. */
    fastForwardBranch: (branch: string, commitSha: string): "updated" | "rejected" =>
      falseOnRace(
        () =>
          api([refEndpoint(branch), "-X", "PATCH", "-f", `sha=${commitSha}`, "-F", "force=false"]),
        NOT_FAST_FORWARD,
      )
        ? "updated"
        : "rejected",
  };
};
