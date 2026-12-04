import type { IssueCommentRecord, AgentLabel } from "../verification/agent-policy.ts";
import {
  restIssueOperations,
  type IssueState,
  listRestIssues,
  listRestIssueComments,
  getRestIssue,
  createRestIssue,
} from "./github/issues.ts";
import { restPullOperations, restCheckOperations } from "./github/pulls.ts";
import {
  type GhProcess,
  type RepoIdentity,
  type GhExec,
  type RestContext,
  createRestContext,
  resolveRepoIdentity,
  createGhExec,
} from "./github/transport.ts";

export {
  MAX_LISTED_PULL_FILES,
  createGhExec,
  parseGitHubRemote,
  resolveRepoIdentity,
} from "./github/transport.ts";
export type {
  RestCheckRun,
  RestCommitStatus,
  RestPullReviewComment,
  RestPullReview,
  IssueComment,
} from "./github/rest-model.ts";
export type { PullFileChange } from "./github/pulls.ts";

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
