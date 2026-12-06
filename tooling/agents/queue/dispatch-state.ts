import { z } from "zod";

import {
  withAgentFooter,
  type IssueCommentRecord,
  TRUSTED_AUTHOR_ASSOCIATIONS,
  parseProposalMarker,
  isAgentAuthored,
} from "../../verification/agent-policy.ts";
import type { IssueComment, GitHubRestClient } from "../github.ts";
import { MS_PER_HOUR, areaForPath } from "../scout/runs.ts";

/** Open `agent:pr` pull requests, plus sessions yet to open one, that the pilot allows at once. */
export const MAX_OPEN_AGENT_PRS = 5;

/**
 * How long a dispatched issue may go without an open pull request, and a pull request without a
 * new head commit, before the dispatcher treats its session as gone.
 */
export const DISPATCH_TIMEOUT_HOURS = 6;

export const DISPATCH_TIMEOUT_MS = DISPATCH_TIMEOUT_HOURS * MS_PER_HOUR;

export const isDispatchHeld = (takenAtMs: number, ownerMs: number, nowMs: number): boolean =>
  takenAtMs > ownerMs && nowMs - takenAtMs <= DISPATCH_TIMEOUT_MS;

const DISPATCH_MARKER_PATTERN = /<!--\s*merit-dispatch:\s*(\{[\s\S]*?\})\s*-->/;

const dispatchMarkerSchema = z.object({
  takenAt: z.string().min(10),
  /** Which `take` or `take-pr` wrote the marker; an older marker written by hand has none. */
  token: z.string().min(1).optional(),
  /** Which answered dispatch this pull request takeover replaces. */
  replaces: z.number().int().positive().optional(),
});

/** What the dispatcher reads of an issue or pull request from a label listing. */
export type ListedItem = {
  number: number;
  title: string;
  body: string;
  labels: readonly string[];
};

export const formatDispatchComment = (
  takenAtMs: number,
  token?: string,
  replaces?: number,
): string =>
  withAgentFooter(
    `Dispatched to a work session.\n\n<!-- merit-dispatch: ${JSON.stringify({ takenAt: new Date(takenAtMs).toISOString(), token, replaces })} -->`,
  );

type DispatchMarker = { takenAtMs: number; token: string | null; replaces: number | undefined };

/** The dispatch marker a trusted repository author wrote in a comment, or null. */
const readDispatchMarker = (comment: IssueCommentRecord): DispatchMarker | null => {
  const raw = TRUSTED_AUTHOR_ASSOCIATIONS.has(comment.authorAssociation)
    ? DISPATCH_MARKER_PATTERN.exec(comment.body)?.[1]
    : undefined;
  if (!raw) {
    return null;
  }
  try {
    const parsed = dispatchMarkerSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return null;
    }
    const takenAtMs = Date.parse(parsed.data.takenAt);
    return Number.isNaN(takenAtMs)
      ? null
      : { takenAtMs, token: parsed.data.token ?? null, replaces: parsed.data.replaces };
  } catch {
    return null;
  }
};

/** The latest `takenAt` of any dispatch marker a trusted repository author wrote, or null. */
export const latestDispatchMs = (comments: readonly IssueCommentRecord[]): number | null => {
  const times = comments.flatMap((comment) => readDispatchMarker(comment)?.takenAtMs ?? []);
  return times.length > 0 ? Math.max(...times) : null;
};

/**
 * The first trusted marker, in the order GitHub stored them, of the latest dispatch round. A
 * marker after the timeout starts a new round. A pull request takeover may also start one sooner
 * by naming the marker it replaces. Rivals name the same marker, so only the first replaces it.
 */
export const currentDispatch = (
  comments: readonly IssueComment[],
): (DispatchMarker & { commentId: number }) | null => {
  let holder: (DispatchMarker & { commentId: number }) | null = null;
  for (const comment of comments.toSorted((a, b) => a.id - b.id)) {
    const marker = readDispatchMarker(comment);
    if (
      marker &&
      (!holder ||
        (marker.replaces === undefined
          ? marker.takenAtMs - holder.takenAtMs > DISPATCH_TIMEOUT_MS
          : marker.replaces === holder.commentId))
    ) {
      holder = { ...marker, commentId: comment.id };
    }
  }
  return holder;
};

export const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

/** The scout areas of the paths an issue's proposal marker names; an issue without a marker has none. */
export const areasOfIssue = (issueBody: string): string[] =>
  unique((parseProposalMarker(issueBody)?.paths ?? []).map(areaForPath)).sort();

export const notPullRequests = <T extends { isPullRequest: boolean }>(items: readonly T[]) =>
  items.filter((item) => !item.isPullRequest);

export const onlyPullRequests = <T extends { isPullRequest: boolean }>(items: readonly T[]) =>
  items.filter((item) => item.isPullRequest);

/**
 * Whether an agent session wrote a comment, review, or reply: it ends with the agent footer and a
 * trusted repository author posted it. Anyone can type the footer, so an untrusted author's footer
 * is outside activity, as an untrusted dispatch marker is.
 */
export const isOwnerText = (body: string | null | undefined, authorAssociation: string): boolean =>
  TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation) && isAgentAuthored(body);

/**
 * Reads an issue or pull request with its comments. `dispatchedAt` is its current dispatch: for a
 * pull request, the takeover marker `take-pr` posted, which a takeover session compares with its own.
 */
export const readIssue = (
  client: Pick<GitHubRestClient, "getIssue" | "listIssueComments">,
  issueNumber: number,
) => {
  const issue = client.getIssue(issueNumber);
  const comments = issue.commentCount > 0 ? client.listIssueComments(issueNumber) : [];
  const dispatchedAtMs = currentDispatch(comments)?.takenAtMs ?? null;
  return {
    number: issue.number,
    state: issue.state.toUpperCase(),
    title: issue.title,
    body: issue.body,
    labels: issue.labels,
    comments,
    dispatchedAt: dispatchedAtMs === null ? null : new Date(dispatchedAtMs).toISOString(),
  };
};
