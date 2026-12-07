import { z } from "zod";

import {
  restPullFileSchema,
  type RestPull,
  toRestPull,
  restPullSchema,
  type RestPullReviewComment,
  restPullReviewCommentSchema,
  isBotUser,
  type RestReviewThread,
  restReviewThreadSchema,
  restOpenedPullSchema,
  toOpenedPull,
  type RestPullReview,
  restPullReviewSchema,
  type RestCheckRun,
  type RestCommitStatus,
  restCheckRunsPageSchema,
  restCommitStatusPageSchema,
  restCommitSchema,
} from "./rest-model.ts";
import { type RestContext, REST_PAGE_SIZE, MAX_LISTED_PULL_FILES } from "./transport.ts";

/** What a pull request changes in one file. */
export type PullFileChange = { path: string; additions: number; deletions: number };

/** The files of a pull request, or null when the list reaches `MAX_LISTED_PULL_FILES` and is truncated. */
const readPullFiles = (
  { endpoint, paginate }: Pick<RestContext, "endpoint" | "paginate">,
  prNumber: number,
) => {
  const files = paginate(
    endpoint(`pulls/${prNumber}/files?per_page=${REST_PAGE_SIZE}`),
    z.array(restPullFileSchema),
  ).flat();
  return files.length >= MAX_LISTED_PULL_FILES ? null : files;
};

const mergeResultSchema = z.object({ merged: z.boolean(), message: z.string() });

export const restPullOperations = ({ repo, endpoint, api, paginate, send }: RestContext) => ({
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

  /**
   * Lists the review threads of a pull request with their resolved state, from the cloud session
   * proxy's `ccr` endpoint; it fails wherever that endpoint does not exist.
   */
  listReviewThreads: (prNumber: number): RestReviewThread[] =>
    z
      .array(restReviewThreadSchema)
      .parse(api([endpoint(`pulls/${prNumber}/ccr/review_threads`)]))
      .map((thread) => ({ resolved: thread.resolved, commentIds: thread.comment_ids })),

  /** GitHub rejects the squash merge if the head moved after the dispatcher read it. */
  squashMerge: (prNumber: number, headSha: string) => {
    const result = mergeResultSchema.parse(
      send("PUT", endpoint(`pulls/${prNumber}/merge`), ["merge_method=squash", `sha=${headSha}`]),
    );
    if (!result.merged) {
      throw new Error(result.message);
    }
  },

  /** Cancels native auto-merge through the cloud session proxy. */
  disableAutoMerge: (prNumber: number) => {
    send("DELETE", endpoint(`pulls/${prNumber}/ccr/auto_merge`));
  },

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
  listPullFiles: (prNumber: number): string[] | null =>
    readPullFiles({ endpoint, paginate }, prNumber)?.flatMap((file) =>
      file.previous_filename ? [file.filename, file.previous_filename] : [file.filename],
    ) ?? null,

  /** Lists each file a pull request changes with its added and removed lines; null as `listPullFiles`. */
  listPullFileChanges: (prNumber: number): PullFileChange[] | null =>
    readPullFiles({ endpoint, paginate }, prNumber)?.map((file) => ({
      path: file.filename,
      additions: file.additions,
      deletions: file.deletions,
    })) ?? null,
});

export const restCheckOperations = ({ endpoint, api, paginate }: RestContext) => ({
  /** Lists every check run and commit status reported for `sha`, including superseded reruns. */
  listCommitChecks: (sha: string): { checkRuns: RestCheckRun[]; statuses: RestCommitStatus[] } => ({
    checkRuns: paginate(
      endpoint(`commits/${sha}/check-runs?per_page=${REST_PAGE_SIZE}`),
      restCheckRunsPageSchema,
    ).flatMap((page) =>
      page.check_runs.map(({ completed_at: completedAt, started_at: startedAt, app, ...run }) => ({
        ...run,
        completedAt,
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(app ? { appId: app.id } : {}),
      })),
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
