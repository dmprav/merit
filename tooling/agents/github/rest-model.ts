import { z } from "zod";

import type { IssueCommentRecord } from "../../verification/agent-policy.ts";

/** An issue or pull request comment with the identity needed to find and edit it later. */
export type RestIssueCommentEntry = {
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
  startedAt?: string | null;
  appId?: number;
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

/** A review thread on a pull request: whether it is resolved and the ids of its comments. */
export type RestReviewThread = {
  resolved: boolean;
  commentIds: number[];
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
  authorLogin?: string;
  updatedAt?: string;
};

export type RestIssue = {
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

export type RestPull = {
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
  /** Whether GitHub auto-merge is on for the pull request. */
  autoMerge: boolean;
  labels: string[];
  baseRefName: string | null;
  headRefName: string;
  headSha: string;
};

type RestOpenedPull = {
  number: number;
  url: string;
  headRefName: string;
};

export const restLabelSchema = z.object({ name: z.string() });

const restCommentSchema = z.object({
  body: z.string().nullable().default(""),
  author_association: z.string().default(""),
  created_at: z.string().default(""),
  user: z.object({ login: z.string(), type: z.string().optional() }).nullable().default(null),
});

/** Whether a bot wrote it: GitHub types the user `Bot`, and an app's login ends in `[bot]`. */
export const isBotUser = (user: { login: string; type?: string | undefined } | null): boolean =>
  user?.type === "Bot" || (user?.login.endsWith("[bot]") ?? false);

export const restIssueCommentSchema = restCommentSchema.extend({
  id: z.number(),
  created_at: z.string(),
  updated_at: z.string().optional(),
});

export const toIssueComment = (comment: z.output<typeof restIssueCommentSchema>): IssueComment => ({
  id: comment.id,
  body: comment.body ?? "",
  authorAssociation: comment.author_association,
  createdAt: comment.created_at,
  isBot: isBotUser(comment.user),
  ...(comment.user ? { authorLogin: comment.user.login } : {}),
  ...(comment.updated_at ? { updatedAt: comment.updated_at } : {}),
});

export const restCommentEntrySchema = z.object({
  id: z.number(),
  body: z.string().nullable().default(""),
  user: z.object({ login: z.string() }).nullable().default(null),
});

export const restCreatedCommentSchema = z.object({ id: z.number() });

export const restIssueSchema = z.object({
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

export const restPullSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullable().default(""),
  state: z.string(),
  merged_at: z.string().nullable().default(null),
  closed_at: z.string().nullable().default(null),
  draft: z.boolean().default(false),
  mergeable: z.boolean().nullable().default(null),
  auto_merge: z.unknown().default(null),
  labels: z.array(restLabelSchema),
  base: z.object({ ref: z.string() }).optional(),
  head: z.object({
    ref: z.string(),
    sha: z.string(),
  }),
});

export const restCheckRunsPageSchema = z.object({
  check_runs: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      completed_at: z.string().nullable().default(null),
      started_at: z.string().nullable().optional(),
      app: z.object({ id: z.number() }).nullable().optional(),
    }),
  ),
});

export const restCommitStatusPageSchema = z.object({
  statuses: z.array(
    z.object({
      context: z.string(),
      state: z.string(),
    }),
  ),
});

export const restPullReviewCommentSchema = z.object({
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

/** The review threads Claude Code cloud sessions' REST proxy serves, which plain REST lacks. */
export const restReviewThreadSchema = z.object({
  resolved: z.boolean(),
  comment_ids: z.array(z.number()),
});

export const restPullReviewSchema = z.object({
  body: z.string().nullable().default(""),
  state: z.string().default("COMMENTED"),
  author_association: z.string().default(""),
  submitted_at: z.string().nullable().default(null),
  user: z.object({ login: z.string(), type: z.string().optional() }).nullable().default(null),
});

export const restPullFileSchema = z.object({
  filename: z.string(),
  previous_filename: z.string().optional(),
  additions: z.number().int().default(0),
  deletions: z.number().int().default(0),
});

export const restCommitSchema = z.object({
  commit: z.object({ committer: z.object({ date: z.string() }) }),
});

export const restOpenedPullSchema = z.object({
  number: z.number(),
  html_url: z.string(),
  head: z.object({ ref: z.string() }),
});

const labelNames = (labels: ReadonlyArray<{ name: string }>) => labels.map((label) => label.name);

export const toRestIssue = (issue: z.output<typeof restIssueSchema>): RestIssue => ({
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

export const toOpenedPull = (pr: z.output<typeof restOpenedPullSchema>): RestOpenedPull => ({
  number: pr.number,
  url: pr.html_url,
  headRefName: pr.head.ref,
});

export const toRestPull = (pr: z.output<typeof restPullSchema>): RestPull => ({
  number: pr.number,
  title: pr.title,
  body: pr.body ?? "",
  state: pr.state,
  mergedAt: pr.merged_at,
  closedAt: pr.closed_at,
  draft: pr.draft,
  mergeable: pr.mergeable,
  autoMerge: pr.auto_merge !== null,
  labels: labelNames(pr.labels),
  baseRefName: pr.base?.ref ?? null,
  headRefName: pr.head.ref,
  headSha: pr.head.sha,
});
