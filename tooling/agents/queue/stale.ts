import { errorMessage } from "../../cli.ts";
import {
  AGENT_LABELS,
  TRUSTED_AUTHOR_ASSOCIATIONS,
  extractLinkedIssueNumbers,
} from "../../verification/agent-policy.ts";
import type {
  GitHubRestClient,
  RestCheckRun,
  RestCommitStatus,
  IssueComment,
  RestPullReview,
  RestPullReviewComment,
} from "../github.ts";
import { MS_PER_HOUR } from "../scout/runs.ts";
import { hasFailedRequiredCheck, normalizeRestChecks, VERIFY_CHECK_NAME } from "./check-status.ts";
import {
  currentDispatch,
  isDispatchHeld,
  isOwnerText,
  latestDispatchMs,
  DISPATCH_TIMEOUT_MS,
  onlyPullRequests,
} from "./dispatch-state.ts";
import { botReviewBodyHasFindings } from "./review-findings.ts";

/**
 * How long a trusted human's comment, review, or reply may go unanswered before `stale` lists the
 * pull request. Shorter than `DISPATCH_TIMEOUT_HOURS`, which still governs bot and CI events: a
 * work session ends once its pull request is clean, so this is how soon a maintainer is answered.
 */
export const HUMAN_COMMENT_WAIT_HOURS = 2;

const HUMAN_COMMENT_WAIT_MS = HUMAN_COMMENT_WAIT_HOURS * MS_PER_HOUR;

/** How far back a closed issue or pull request still counts as just finished. */
const CLOSED_TAG_WINDOW_MS = 48 * 60 * 60 * 1000;

/**
 * The `issue:<n>` and `pr:<n>` session tags of agent issues and pull requests closed in the last
 * 48 hours, so the dispatcher archives only sessions whose work is over without looking each up.
 */
export const closedAgentTags = (client: GitHubRestClient, nowMs: number): string[] => {
  const sinceMs = nowMs - CLOSED_TAG_WINDOW_MS;
  const since = new Date(sinceMs).toISOString();
  const tags = [AGENT_LABELS.inProgress, AGENT_LABELS.ready, AGENT_LABELS.pr].flatMap((label) =>
    client
      .listClosedIssues(label, since)
      // GitHub filters by last update, which a later comment or label also moves.
      .filter(({ closedAt }) => Date.parse(closedAt ?? "") >= sinceMs)
      .map(({ number, isPullRequest }) => `${isPullRequest ? "pr" : "issue"}:${number}`),
  );
  // An issue closed while its pull request is still open keeps its session: that session
  // still answers the pull request's reviews.
  const openIssueBranches = new Set(
    client
      .listOpenPulls()
      .flatMap(({ headRefName }) => /^claude\/issue-(\d+)$/.exec(headRefName)?.[1] ?? []),
  );
  return [...new Set(tags)]
    .filter((tag) => !(tag.startsWith("issue:") && openIssueBranches.has(tag.slice(6))))
    .toSorted();
};

export type StalePr = {
  number: number;
  headRefName: string;
  issueNumber: number | null;
  reason: string;
  takeoverCommentId: number | null;
};

/**
 * When the aggregate required check last finished without passing on the head, or null; just after
 * the head commit when GitHub gave no completion time.
 */
const failedVerifyAtMs = (
  checks: { checkRuns: readonly RestCheckRun[]; statuses: readonly RestCommitStatus[] },
  headMs: number,
): number | null => {
  if (!hasFailedRequiredCheck(normalizeRestChecks(checks))) {
    return null;
  }
  const latest = checks.checkRuns
    .filter((run) => run.name === VERIFY_CHECK_NAME)
    .toSorted((a, b) => b.id - a.id)[0];
  // An undated failure still follows the head commit, so only later owner activity answers it.
  return Date.parse(latest?.completedAt ?? "") || headMs + 1;
};

/**
 * Reads whether a review comment sits in a thread that is still open, fetching the threads once and
 * only when asked. A comment in no listed thread, or threads that cannot be read, count as open, so
 * an unreadable state lists the pull request rather than hiding a real review.
 */
const unresolvedThreadCheck = (
  client: Pick<GitHubRestClient, "listReviewThreads">,
  prNumber: number,
  warn: (line: string) => void,
): ((commentId: number) => boolean) => {
  let threads: ReturnType<GitHubRestClient["listReviewThreads"]> | null | undefined;
  return (commentId) => {
    if (threads === undefined) {
      try {
        threads = client.listReviewThreads(prNumber);
      } catch (error) {
        warn(`Review threads of #${prNumber} could not be read: ${errorMessage(error)}`);
        threads = null;
      }
    }
    const thread = threads?.find(({ commentIds }) => commentIds.includes(commentId));
    return thread?.resolved !== true;
  };
};

/**
 * When an agent session last wrote a comment, review, or reply (a takeover's dispatch marker is
 * not one: it reserves the pull request and answers nothing), or null when none did.
 */
export const latestOwnerTextMs = ({
  comments,
  reviews,
  replies,
}: {
  comments: readonly IssueComment[];
  reviews: readonly RestPullReview[];
  replies: readonly RestPullReviewComment[];
}): number | null => {
  const times = [
    ...comments
      .filter((c) => isOwnerText(c.body, c.authorAssociation) && latestDispatchMs([c]) === null)
      .map((c) => Date.parse(c.createdAt)),
    ...reviews
      .filter((r) => r.submittedAt && isOwnerText(r.body, r.authorAssociation))
      .map((r) => Date.parse(r.submittedAt ?? "")),
    ...replies
      .filter((r) => isOwnerText(r.body, r.author_association))
      .map((r) => Date.parse(r.created_at)),
  ];
  return times.length > 0 ? Math.max(...times) : null;
};

export const latestPullOwnerMs = (
  headMs: number,
  text: Parameters<typeof latestOwnerTextMs>[0],
): number => Math.max(headMs, latestOwnerTextMs(text) ?? Number.NEGATIVE_INFINITY);

type OutsideEvent = { at: number; waitMs: number };

/**
 * The comments, reviews, and replies after `afterMs` that someone other than the owner wrote and
 * that need an answer, each with how long it may wait. A bot's summaries, walkthroughs, and edits
 * need none. A review that requests changes or reports a finding in its body needs an answer,
 * as does a comment in a thread nobody resolved. A trusted human waits
 * `HUMAN_COMMENT_WAIT_HOURS`, everything else `DISPATCH_TIMEOUT_HOURS`.
 */
const unansweredOutsideEvents = ({
  comments,
  reviews,
  replies,
  isUnresolvedThread,
  afterMs,
}: {
  comments: readonly IssueComment[];
  reviews: readonly RestPullReview[];
  replies: readonly RestPullReviewComment[];
  isUnresolvedThread: (commentId: number) => boolean;
  afterMs: number;
}): OutsideEvent[] => {
  const waitFor = (authorAssociation: string, isBot: boolean) =>
    !isBot && TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation)
      ? HUMAN_COMMENT_WAIT_MS
      : DISPATCH_TIMEOUT_MS;

  return [
    ...comments
      .filter((c) => !c.isBot && !isOwnerText(c.body, c.authorAssociation))
      .map((c) => ({ at: Date.parse(c.createdAt), waitMs: waitFor(c.authorAssociation, false) })),
    ...reviews
      .filter(
        (r) =>
          !isOwnerText(r.body, r.authorAssociation) &&
          (r.isBot
            ? r.state === "CHANGES_REQUESTED" || botReviewBodyHasFindings(r)
            : !(r.state === "APPROVED" && !r.body?.trim())),
      )
      .map((r) => ({
        at: Date.parse(r.submittedAt ?? ""),
        waitMs: waitFor(r.authorAssociation, r.isBot),
      })),
    ...replies
      .filter(
        (r) =>
          !isOwnerText(r.body, r.author_association) &&
          Date.parse(r.created_at) > afterMs &&
          (!r.isBot || isUnresolvedThread(r.id)),
      )
      .map((r) => ({
        at: Date.parse(r.created_at),
        waitMs: waitFor(r.author_association, r.isBot),
      })),
  ].filter(({ at }) => at > afterMs);
};

/**
 * Lists open agent pull requests whose owner looks gone. The owner's last activity is the latest of
 * the head commit and any agent-written (footer) comment, review, or review reply from a trusted
 * author. A pull request is listed when, after that, the required check failed on the head or
 * anyone else reviewed or commented, and such an event has gone unanswered for
 * `DISPATCH_TIMEOUT_HOURS`, or `HUMAN_COMMENT_WAIT_HOURS` for a trusted human. A bot's output counts
 * as a review requesting changes or reporting findings, or a comment in an unresolved thread. Its issue
 * comments and edits, such as a summary or the Review Packet, never do. A takeover's dispatch marker with no owner activity after it reserves
 * the pull request for `DISPATCH_TIMEOUT_HOURS`, so no second takeover starts; once it is older, the
 * pull request is listed again if the work is still unanswered. A pull request waiting on the
 * maintainer, or one a session already answered, is not listed. A pull request handed to a human
 * is left alone. Reads only.
 */
export const findStalePrs = (
  client: GitHubRestClient,
  nowMs: number,
  warn: (line: string) => void = () => {},
): StalePr[] =>
  onlyPullRequests(client.listOpenIssues(AGENT_LABELS.pr))
    .toSorted((a, b) => a.number - b.number)
    .filter((item) => !item.labels.includes(AGENT_LABELS.needsHuman))
    .flatMap((item): StalePr[] => {
      const pr = client.getPull(item.number);
      const headMs = Date.parse(client.getCommitDate(pr.headSha));
      const comments = client.listIssueComments(pr.number);
      const reviews = client.listReviews(pr.number).filter((review) => review.submittedAt);
      const replies = client.listReviewComments(pr.number);

      // A takeover marker reserves the pull request; it is not an answer to anything.
      const isTakeover = (c: IssueComment) => latestDispatchMs([c]) !== null;

      const ownerMs = latestPullOwnerMs(headMs, { comments, reviews, replies });

      const verifyMs = failedVerifyAtMs(client.listCommitChecks(pr.headSha), headMs);

      const outside = unansweredOutsideEvents({
        comments: comments.filter((c) => !isTakeover(c)),
        reviews,
        replies,
        isUnresolvedThread: unresolvedThreadCheck(client, pr.number, warn),
        afterMs: ownerMs,
      });

      const verifyUnanswered = verifyMs !== null && verifyMs > ownerMs;
      const events = [
        ...(verifyUnanswered
          ? [
              {
                at: verifyMs,
                waitMs: DISPATCH_TIMEOUT_MS,
                reason: `${VERIFY_CHECK_NAME} failed on ${pr.headSha.slice(0, 7)}`,
              },
            ]
          : []),
        ...outside.map((event) => ({
          ...event,
          reason: "review or comment unanswered by the session",
        })),
      ]
        .filter((event) => nowMs - event.at > event.waitMs)
        .toSorted((a, b) => a.at - b.at);
      const oldest = events[0];
      const takeover = currentDispatch(comments);
      const reserved = takeover && isDispatchHeld(takeover.takenAtMs, ownerMs, nowMs);
      return oldest && !reserved
        ? [
            {
              number: pr.number,
              headRefName: pr.headRefName,
              issueNumber: extractLinkedIssueNumbers(pr.body)[0] ?? null,
              reason: oldest.reason,
              takeoverCommentId: takeover?.commentId ?? null,
            },
          ]
        : [];
    });
