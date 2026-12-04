import {
  AGENT_LABELS,
  extractLinkedIssueNumbers,
  isAgentAuthored,
  withAgentFooter,
} from "../../verification/agent-policy.ts";
import type { GitHubRestClient, IssueComment } from "../github.ts";
import { MS_PER_DAY } from "../scout/runs.ts";
import { extractLatestTrustedRejectionReason } from "../scout/tracked-issues.ts";
import {
  notPullRequests,
  type ListedItem,
  currentDispatch,
  onlyPullRequests,
  DISPATCH_TIMEOUT_MS,
} from "./dispatch-state.ts";
import { linkedIssueNumbers } from "./dispatch.ts";

/** A maintainer's closing comment may land moments after the pull request closes. */
const REJECTION_COMMENT_GRACE_MS = 5 * 60 * 1000;

export type SweepReport = {
  /** Whether the changes were written, or only reported. */
  applied: boolean;
  /** Issues released because no pull request appeared before the timeout. */
  released: Array<{ number: number; takenAt: string }>;
  /** Issues rejected because their pull request was closed without merging. */
  rejected: Array<{ number: number; pullRequest: number; reason: string }>;
  /** `agent:in-progress` issues with no dispatch marker; left as they are for a maintainer. */
  unmarked: number[];
};

const CLOSED_WITHOUT_MERGE = "Closed without merging";

/** How far back a sweep looks for rejected issues that closed still labeled `agent:in-progress`. */
const CLOSED_IN_PROGRESS_LOOKBACK_MS = 7 * MS_PER_DAY;

/**
 * Finishes rejections that closed an issue but failed to release it: a rejected (`wontfix`) issue
 * closed within the lookback that still carries `agent:in-progress` loses it. Later sweeps list only
 * open issues, so without this the label would stay.
 */
const releaseClosedRejections = (client: GitHubRestClient, nowMs: number): void => {
  const since = new Date(nowMs - CLOSED_IN_PROGRESS_LOOKBACK_MS).toISOString();
  for (const issue of notPullRequests(client.listClosedIssues(AGENT_LABELS.inProgress, since))) {
    if (issue.labels.includes(AGENT_LABELS.wontfix)) {
      client.removeLabel(issue.number, AGENT_LABELS.inProgress);
    }
  }
};

type InProgressIssue = {
  number: number;
  takenAtMs: number | null;
  comments: readonly IssueComment[];
};

/** The closed, unmerged pull request that rejected the issue's current dispatch, if any. */
const findRejectingPr = (
  client: Pick<GitHubRestClient, "getPull">,
  issue: InProgressIssue,
  closedPrs: readonly ListedItem[],
): { number: number; closedAtMs: number } | null => {
  if (issue.takenAtMs === null) {
    return null;
  }
  const rejections = closedPrs
    .filter((pr) => extractLinkedIssueNumbers(pr.body).includes(issue.number))
    .map((pr) => client.getPull(pr.number))
    .filter((pr) => pr.mergedAt === null && pr.closedAt !== null)
    .map((pr) => ({ number: pr.number, closedAtMs: Date.parse(pr.closedAt ?? "") }))
    .filter(({ closedAtMs }) => closedAtMs >= (issue.takenAtMs ?? 0));
  return rejections.toSorted((a, b) => b.closedAtMs - a.closedAtMs)[0] ?? null;
};

/**
 * Why a pull request was closed: the latest trusted comment that neither an agent nor a bot wrote
 * and that arrived by shortly after it closed. Agents and the maintainer share a login, so the
 * footer, not the author, tells an agent's comment from the maintainer's.
 */
export const rejectionReasonFor = (
  comments: readonly IssueComment[],
  closedAtMs: number,
): string | undefined =>
  extractLatestTrustedRejectionReason(
    comments.filter(
      (comment) =>
        !comment.isBot &&
        !isAgentAuthored(comment.body) &&
        Date.parse(comment.createdAt) <= closedAtMs + REJECTION_COMMENT_GRACE_MS,
    ),
  );

const loadInProgressIssues = (client: GitHubRestClient): InProgressIssue[] =>
  notPullRequests(client.listOpenIssues(AGENT_LABELS.inProgress)).map((issue) => {
    const comments = client.listIssueComments(issue.number);
    return {
      number: issue.number,
      takenAtMs: currentDispatch(comments)?.takenAtMs ?? null,
      comments,
    };
  });

/** Pull requests closed since the earliest dispatch; none when no issue has a dispatch marker. */
const listClosedPrsSinceFirstDispatch = (
  client: GitHubRestClient,
  inProgress: readonly InProgressIssue[],
): ListedItem[] => {
  const firstTakenAtMs = Math.min(...inProgress.map((issue) => issue.takenAtMs ?? Infinity));
  return Number.isFinite(firstTakenAtMs)
    ? onlyPullRequests(
        client.listClosedIssues(AGENT_LABELS.pr, new Date(firstTakenAtMs).toISOString()),
      )
    : [];
};

/** Rejects an issue whose pull request was closed unmerged: label, comment, close, then release. */
const rejectIssue = (
  client: GitHubRestClient,
  issue: InProgressIssue,
  rejectingPr: { number: number; closedAtMs: number },
  { apply, reopened, report }: { apply: boolean; reopened: boolean; report: SweepReport },
): void => {
  const reason = rejectionReasonFor(
    client.listIssueComments(rejectingPr.number),
    rejectingPr.closedAtMs,
  );
  const comment = withAgentFooter(
    reason
      ? `${reason}\n\nPull request #${rejectingPr.number} was closed without merging.`
      : `${CLOSED_WITHOUT_MERGE} (pull request #${rejectingPr.number}).`,
  );
  const recorded = issue.comments.some((existing) => existing.body.trim() === comment.trim());
  if (reopened && recorded) {
    // The maintainer reopened an issue this sweep already rejected for this pull request. It stays
    // open, but a rejection that failed to release it left `agent:in-progress`, which would block
    // dispatch and count against the pilot cap.
    if (apply) {
      client.removeLabel(issue.number, AGENT_LABELS.inProgress);
    }
    return;
  }
  if (apply) {
    // A maintainer may have reopened or merged the pull request since the sweep listed it, so read
    // it again just before the first write. It can still be reopened between this read and the
    // writes below; the issue is then closed while its pull request is open, and reopening the
    // issue is left to the maintainer who reopened the pull request.
    const current = client.getPull(rejectingPr.number);
    if (current.state.toUpperCase() === "OPEN" || current.mergedAt !== null) {
      return;
    }
  }
  report.rejected.push({
    number: issue.number,
    pullRequest: rejectingPr.number,
    reason: reason ?? CLOSED_WITHOUT_MERGE,
  });
  if (!apply) {
    return;
  }
  client.addLabels(issue.number, [AGENT_LABELS.wontfix]);
  if (!recorded) {
    client.postIssueComment(issue.number, comment);
  }
  client.closeIssueAsNotPlanned(issue.number);
  client.removeLabel(issue.number, AGENT_LABELS.inProgress);
};

/** Releases a timed-out dispatch so `ready` lists the issue again, unless a newer one holds it. */
const releaseIssue = (
  client: GitHubRestClient,
  issue: InProgressIssue & { takenAtMs: number },
  { apply, report }: { apply: boolean; report: SweepReport },
): void => {
  // Another sweep may have released the issue and a check taken it again since it was listed. This
  // narrows that window; it does not close it, because the read and the unlabel are not atomic.
  if (
    apply &&
    currentDispatch(client.listIssueComments(issue.number))?.takenAtMs !== issue.takenAtMs
  ) {
    return;
  }
  report.released.push({
    number: issue.number,
    takenAt: new Date(issue.takenAtMs).toISOString(),
  });
  if (apply) {
    client.removeLabel(issue.number, AGENT_LABELS.inProgress);
  }
};

/**
 * Settles one marked issue that no open pull request covers: rejects it when its pull request was
 * closed unmerged, releases it when the dispatch timed out, and otherwise leaves it. A pull request
 * closed within `REJECTION_COMMENT_GRACE_MS` is left for a later sweep, so a closing reason the
 * maintainer posts just after closing is the one recorded.
 */
const settleUncoveredIssue = (
  client: GitHubRestClient,
  issue: InProgressIssue & { takenAtMs: number },
  closedPrs: readonly ListedItem[],
  context: { apply: boolean; nowMs: number; reopened: boolean; report: SweepReport },
): void => {
  const rejectingPr = findRejectingPr(client, issue, closedPrs);
  if (rejectingPr) {
    if (context.nowMs - rejectingPr.closedAtMs >= REJECTION_COMMENT_GRACE_MS) {
      rejectIssue(client, issue, rejectingPr, context);
    }
  } else if (context.nowMs - issue.takenAtMs > DISPATCH_TIMEOUT_MS) {
    releaseIssue(client, issue, context);
  }
};

/**
 * Settles dispatched issues whose session cannot finish them. An issue whose pull request was
 * closed without merging since it was taken is labeled `wontfix`, given the maintainer's closing
 * comment as its reason, closed as not planned, and only then released from `agent:in-progress`,
 * so an interrupted sweep leaves an issue the next sweep finishes. An in-progress issue with no
 * open pull request linking it, whose latest dispatch is older than `DISPATCH_TIMEOUT_HOURS`, is
 * released so `ready` lists it again. One with no dispatch marker is only reported. A rejected
 * issue that closed but kept `agent:in-progress`, because a sweep stopped after closing it, loses
 * the label. A rejected issue the maintainer reopened (`state_reason` `reopened`) that already holds
 * the rejection comment for that pull request is not rejected again; it stays open and only loses
 * `agent:in-progress`. Without `apply`, only reports
 * what it would do.
 */
export const sweepDispatches = (
  client: GitHubRestClient,
  { apply, nowMs }: { apply: boolean; nowMs: number },
): SweepReport => {
  if (apply) {
    releaseClosedRejections(client, nowMs);
  }
  const inProgress = loadInProgressIssues(client);
  const report: SweepReport = { applied: apply, released: [], rejected: [], unmarked: [] };
  if (inProgress.length === 0) {
    return report;
  }

  const covered = linkedIssueNumbers(client.listOpenPulls());
  const closedPrs = listClosedPrsSinceFirstDispatch(client, inProgress);
  for (const issue of inProgress) {
    if (issue.takenAtMs === null) {
      report.unmarked.push(issue.number);
      continue;
    }
    // Read in both modes, so a dry run reports what an applied sweep would do.
    const live = client.getIssue(issue.number);
    if (live.state.toUpperCase() !== "OPEN") {
      // Another sweep may have closed the issue since it was listed; do not comment twice.
      continue;
    }
    if (!covered.has(issue.number)) {
      settleUncoveredIssue(client, { ...issue, takenAtMs: issue.takenAtMs }, closedPrs, {
        apply,
        nowMs,
        reopened: live.stateReason === "reopened",
        report,
      });
    }
  }
  return report;
};
