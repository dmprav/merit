import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { z } from "zod";

import { errorMessage, parseCliArgs, parseWholeNumber, stripLeadingSeparator } from "../cli.ts";
import { REPO_ROOT } from "../paths.ts";
import {
  AGENT_LABELS,
  extractLinkedIssueNumbers,
  findAppliedMigrationEdits,
  isAgentAuthored,
  parseProposalMarker,
  stripAgentFooter,
  TRUSTED_AUTHOR_ASSOCIATIONS,
  withAgentFooter,
  type IssueCommentRecord,
} from "../verification/agent-policy.ts";
import { readChangedFiles, type ChangedFile } from "../verification/verification-record.ts";
import {
  createGitHubRestClient,
  type GitHubRestClient,
  type IssueComment,
  type RestCheckRun,
  type RestCommitStatus,
  type RestPullReview,
  type RestPullReviewComment,
} from "./github.ts";
import { classifyProposalTier } from "./proposal.ts";
import { autoMergeBlocker } from "./queue/auto-merge.ts";
import { type CheckReport, runCheck } from "./queue/check.ts";
import {
  buildDesk,
  countPullLines,
  countMaintainerTouches,
  deskBodyChanged,
  DESK_TITLE,
  PIN_NOTE,
  readPilotStartedAt,
  RECENT_REJECTION_MS,
  reviewKindOf,
  type Desk,
  type DeskItem,
  type PilotPr,
} from "./queue/desk.ts";
import { buildDue, startRuns } from "./scout/commands.ts";
import { createScoutPorts, type ScoutPorts } from "./scout/ports.ts";
import { areaForPath, MS_PER_DAY, MS_PER_HOUR } from "./scout/runs.ts";
import { readSkippedLines, readStateLinks, winningChain } from "./scout/state-comments.ts";
import { SCOUT_STATE_ISSUE_NUMBER } from "./scout/state-marker.ts";
import { compactReason, extractLatestTrustedRejectionReason } from "./scout/tracked-issues.ts";

/** Open `agent:pr` pull requests, plus sessions yet to open one, that the pilot allows at once. */
export const MAX_OPEN_AGENT_PRS = 5;

/**
 * How long a dispatched issue may go without an open pull request, and a pull request without a
 * new head commit, before the dispatcher treats its session as gone.
 */
export const DISPATCH_TIMEOUT_HOURS = 6;

const DISPATCH_TIMEOUT_MS = DISPATCH_TIMEOUT_HOURS * MS_PER_HOUR;

/**
 * How long a trusted human's comment, review, or reply may go unanswered before `stale` lists the
 * pull request. Shorter than `DISPATCH_TIMEOUT_HOURS`, which still governs bot and CI events: a
 * work session ends once its pull request is clean, so this is how soon a maintainer is answered.
 */
export const HUMAN_COMMENT_WAIT_HOURS = 2;

const HUMAN_COMMENT_WAIT_MS = HUMAN_COMMENT_WAIT_HOURS * MS_PER_HOUR;

/** A maintainer's closing comment may land moments after the pull request closes. */
const REJECTION_COMMENT_GRACE_MS = 5 * 60 * 1000;

const DISPATCH_MARKER_PATTERN = /<!--\s*merit-dispatch:\s*(\{[\s\S]*?\})\s*-->/;

const dispatchMarkerSchema = z.object({
  takenAt: z.string().min(10),
  /** Which `take` or `take-pr` wrote the marker; an older marker written by hand has none. */
  token: z.string().min(1).optional(),
});

/** The check that aggregates every required CI job on a pull request. */
const VERIFY_CHECK_NAME = "verify";

/** Labels that keep an `agent:ready` issue from being dispatched. */
const NOT_DISPATCHABLE_LABELS = [
  AGENT_LABELS.inProgress,
  AGENT_LABELS.needsHuman,
  AGENT_LABELS.design,
  AGENT_LABELS.proposed,
  AGENT_LABELS.wontfix,
] as const;

export type PrCheckStatus = {
  name: string;
  status: string;
  conclusion: string | null;
};

export type RawStatusCheckEntry = {
  name?: string;
  context?: string;
  status?: string;
  state?: string;
  conclusion?: string | null;
};

/** What the dispatcher reads of an issue or pull request from a label listing. */
type ListedItem = {
  number: number;
  title: string;
  body: string;
  labels: readonly string[];
};

export const formatDispatchComment = (takenAtMs: number, token?: string): string =>
  withAgentFooter(
    `Dispatched to a work session.\n\n<!-- merit-dispatch: ${JSON.stringify({ takenAt: new Date(takenAtMs).toISOString(), ...(token ? { token } : {}) })} -->`,
  );

type DispatchMarker = { takenAtMs: number; token: string | null };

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
    const takenAtMs = parsed.success ? Date.parse(parsed.data.takenAt) : Number.NaN;
    return Number.isNaN(takenAtMs) ? null : { takenAtMs, token: parsed.data?.token ?? null };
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
 * The dispatch that holds an issue: the first trusted marker, in the order GitHub stored them, of
 * the latest round. A marker more than `DISPATCH_TIMEOUT_HOURS` after the holder's starts a new
 * round, because by then the holder expired and `sweep` released it. A marker within that window is
 * a rival take's that read the issue before the holder's landed, and it loses.
 */
export const currentDispatch = (comments: readonly IssueComment[]): DispatchMarker | null => {
  let holder: DispatchMarker | null = null;
  for (const comment of comments.toSorted((a, b) => a.id - b.id)) {
    const marker = readDispatchMarker(comment);
    if (marker && (!holder || marker.takenAtMs - holder.takenAtMs > DISPATCH_TIMEOUT_MS)) {
      holder = marker;
    }
  }
  return holder;
};

export const normalizeStatusCheckRollup = (
  rollup: readonly RawStatusCheckEntry[] | null | undefined,
): PrCheckStatus[] =>
  (rollup ?? []).map((check) => {
    const name = check.name ?? check.context ?? "unknown";
    if (check.status) {
      return {
        name,
        status: check.status.toUpperCase(),
        conclusion: check.conclusion ? check.conclusion.toUpperCase() : null,
      };
    }
    const normalizedState = check.state?.toUpperCase();
    const isPendingContext = normalizedState === "PENDING" || normalizedState === "EXPECTED";
    return {
      name,
      status: isPendingContext ? "IN_PROGRESS" : "COMPLETED",
      conclusion: isPendingContext
        ? null
        : (check.conclusion?.toUpperCase() ?? normalizedState ?? null),
    };
  });

/** Normalizes GitHub REST check-runs (keeping the latest rerun per name) and combined commit statuses. */
export const normalizeRestChecks = ({
  checkRuns,
  statuses,
}: {
  checkRuns: readonly RestCheckRun[];
  statuses: readonly RestCommitStatus[];
}): PrCheckStatus[] => {
  const latestByName = new Map<string, RestCheckRun>();
  for (const run of checkRuns) {
    const existing = latestByName.get(run.name);
    if (!existing || run.id > existing.id) {
      latestByName.set(run.name, run);
    }
  }
  const entries: RawStatusCheckEntry[] = [
    ...[...latestByName.values()].map((run) => ({
      name: run.name,
      status: run.status,
      conclusion: run.conclusion,
    })),
    ...statuses.map((status) => ({
      context: status.context,
      state: status.state,
    })),
  ];
  return normalizeStatusCheckRollup(entries);
};

const isPassingConclusion = (conclusion: string | null) =>
  conclusion === "SUCCESS" || conclusion === "SKIPPED" || conclusion === "NEUTRAL";

/** Whether the aggregate required check finished and did not pass. */
export const hasFailedRequiredCheck = (checks: readonly PrCheckStatus[]): boolean =>
  checks.some(
    (check) =>
      check.name === VERIFY_CHECK_NAME &&
      check.status === "COMPLETED" &&
      !isPassingConclusion(check.conclusion),
  );

/**
 * Whether the aggregate required check ran on the head and every result under its name (a check
 * run and a commit status can share it) finished with success; a skipped or neutral verify is no
 * evidence the verification ran.
 */
export const hasPassedRequiredCheck = (checks: readonly PrCheckStatus[]): boolean => {
  const verify = checks.filter((check) => check.name === VERIFY_CHECK_NAME);
  return (
    verify.length > 0 &&
    verify.every((check) => check.status === "COMPLETED" && check.conclusion === "SUCCESS")
  );
};

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

/** The scout areas of the paths an issue's proposal marker names; an issue without a marker has none. */
export const areasOfIssue = (issueBody: string): string[] =>
  unique((parseProposalMarker(issueBody)?.paths ?? []).map(areaForPath)).sort();

/** Whether an issue is open, `agent:ready`, and free of every label that holds it back. */
export const isDispatchable = (issue: {
  state: string;
  labels: readonly string[];
  isPullRequest?: boolean;
}): boolean =>
  issue.state.toUpperCase() === "OPEN" &&
  !issue.isPullRequest &&
  issue.labels.includes(AGENT_LABELS.ready) &&
  !NOT_DISPATCHABLE_LABELS.some((label) => issue.labels.includes(label));

const linkedIssueNumbers = (prs: readonly Pick<ListedItem, "body">[]): Set<number> =>
  new Set(prs.flatMap((pr) => extractLinkedIssueNumbers(pr.body)));

export type DispatchableIssue = { number: number; title: string; areas: string[] };

export type ReadyReport =
  | { status: "ready"; issues: DispatchableIssue[] }
  | { status: "idle"; reason: "pilot_cap" | "nothing_dispatchable" };

/**
 * Lists the `agent:ready` issues a work session may start now, oldest first. The pilot allows
 * `MAX_OPEN_AGENT_PRS` open agent pull requests plus sessions yet to open one. An issue is skipped
 * while any open pull request closes it, and waits while an open agent pull request changes a file in one of its areas, or while another in-progress
 * issue, or an issue listed before it, holds one of them. An open agent pull request whose files
 * GitHub cannot list in full (`filesOfPr` returns null) could touch any area, so every issue that
 * names an area waits while it is open.
 */
export const selectDispatchableIssues = ({
  ready,
  inProgress,
  openPrs,
  allOpenPrs = openPrs,
  filesOfPr,
}: {
  ready: readonly ListedItem[];
  inProgress: readonly ListedItem[];
  /** The open `agent:pr` pull requests, which the pilot cap and the conflict limit count. */
  openPrs: readonly ListedItem[];
  /** Every open pull request, labeled or not; an issue one of them closes is already being built. */
  allOpenPrs?: readonly ListedItem[];
  /** The paths a pull request changes, or null when they are not all known. */
  filesOfPr: (prNumber: number) => readonly string[] | null;
}): ReadyReport => {
  const covered = linkedIssueNumbers(openPrs);
  const sessionsWithoutPr = inProgress.filter((issue) => !covered.has(issue.number)).length;
  const room = MAX_OPEN_AGENT_PRS - openPrs.length - sessionsWithoutPr;
  if (room <= 0) {
    return { status: "idle", reason: "pilot_cap" };
  }

  const prFiles = openPrs.map((pr) => filesOfPr(pr.number));
  const anyAreaBusy = prFiles.includes(null);
  const busyAreas = new Set([
    ...prFiles.flatMap((files) => (files ?? []).map(areaForPath)),
    ...inProgress.flatMap((issue) => areasOfIssue(issue.body)),
  ]);
  const linked = linkedIssueNumbers(allOpenPrs);
  const issues: DispatchableIssue[] = [];
  for (const issue of ready.toSorted((a, b) => a.number - b.number)) {
    const areas = areasOfIssue(issue.body);
    if (
      issues.length < room &&
      isDispatchable({ state: "open", labels: issue.labels }) &&
      !linked.has(issue.number) &&
      !areas.some((area) => anyAreaBusy || busyAreas.has(area))
    ) {
      issues.push({ number: issue.number, title: issue.title, areas });
      areas.forEach((area) => busyAreas.add(area));
    }
  }
  return issues.length > 0
    ? { status: "ready", issues }
    : { status: "idle", reason: "nothing_dispatchable" };
};

const notPullRequests = <T extends { isPullRequest: boolean }>(items: readonly T[]) =>
  items.filter((item) => !item.isPullRequest);

const onlyPullRequests = <T extends { isPullRequest: boolean }>(items: readonly T[]) =>
  items.filter((item) => item.isPullRequest);

const buildReadyReport = (client: GitHubRestClient): ReadyReport =>
  selectDispatchableIssues({
    ready: notPullRequests(client.listOpenIssues(AGENT_LABELS.ready)),
    inProgress: notPullRequests(client.listOpenIssues(AGENT_LABELS.inProgress)),
    openPrs: onlyPullRequests(client.listOpenIssues(AGENT_LABELS.pr)),
    allOpenPrs: client.listOpenPulls(),
    filesOfPr: (prNumber) => client.listPullFiles(prNumber),
  });

export type TakeReport = {
  /** The `dispatchedAt` of every issue in `taken`, which the check passes to each session. */
  dispatchedAt: string;
  taken: number[];
  skipped: Array<{ number: number; reason: string }>;
  /** Issues whose take failed part-way; the others in the same call are unaffected. */
  failed: Array<{ number: number; error: string }>;
};

type TakeClient = Pick<
  GitHubRestClient,
  "getIssue" | "listIssueComments" | "postIssueComment" | "addLabels" | "listOpenPulls"
>;

const RESERVED_ELSEWHERE = "another take reserved it";

/** Why an issue cannot be taken now, or null when it can. */
const whyNotTakeable = (
  client: TakeClient,
  number: number,
  linked: ReadonlySet<number>,
): string | null => {
  if (linked.has(number)) {
    return "an open pull request closes it";
  }
  return isDispatchable(client.getIssue(number)) ? null : "not dispatchable";
};

/**
 * Reserves an issue or pull request with a dispatch marker carrying `token`, unless a dispatch
 * younger than `DISPATCH_TIMEOUT_HOURS` holds it, then reads it again: the reservation holds only
 * if that marker is the current dispatch (`currentDispatch`).
 */
const reserve = (
  client: Pick<GitHubRestClient, "listIssueComments" | "postIssueComment">,
  number: number,
  nowMs: number,
  token: string,
): boolean => {
  const holder = currentDispatch(client.listIssueComments(number));
  if (holder && nowMs - holder.takenAtMs <= DISPATCH_TIMEOUT_MS) {
    return false;
  }
  client.postIssueComment(number, formatDispatchComment(nowMs, token));
  return currentDispatch(client.listIssueComments(number))?.token === token;
};

/**
 * Takes one issue: checks it, reserves it with a dispatch marker carrying `token`, then reads it
 * again and keeps it only if that marker holds the issue (`currentDispatch`) and the issue is still
 * dispatchable with no open pull request closing it. Only the holder labels it `agent:in-progress`.
 * A take that loses the reservation leaves the holder's label alone. A reservation never labeled,
 * because its take failed or the issue stopped being dispatchable, blocks other takes until it is
 * `DISPATCH_TIMEOUT_HOURS` old, as `sweep` releases a labeled one. The pilot cap and area limit come
 * from `ready` and are not checked again here.
 */
const takeIssue = (
  client: TakeClient,
  number: number,
  { nowMs, token, linked }: { nowMs: number; token: string; linked: ReadonlySet<number> },
): string | null => {
  const before = whyNotTakeable(client, number, linked);
  if (before) {
    return before;
  }
  if (!reserve(client, number, nowMs, token)) {
    return RESERVED_ELSEWHERE;
  }
  const after = whyNotTakeable(client, number, linkedIssueNumbers(client.listOpenPulls()));
  if (after) {
    return after;
  }
  client.addLabels(number, [AGENT_LABELS.inProgress]);
  return null;
};

/**
 * Marks each issue as dispatched, so that of two checks taking the same issue at once only one
 * takes it (see `takeIssue`). An issue another check took, a maintainer held back, or an open pull
 * request already closes, since `ready` listed it, is skipped. The marker comment goes before the
 * label: an interrupted take then leaves an issue that is still ready, never one in progress without
 * a time. One issue's failure is reported in `failed` and does not hide the issues taken before or
 * after it.
 */
export const takeIssues = (
  client: TakeClient,
  numbers: readonly number[],
  nowMs: number,
  newToken: () => string = randomUUID,
): TakeReport => {
  const report: TakeReport = {
    dispatchedAt: new Date(nowMs).toISOString(),
    taken: [],
    skipped: [],
    failed: [],
  };
  const linked = linkedIssueNumbers(client.listOpenPulls());
  for (const number of unique(numbers)) {
    try {
      const skipped = takeIssue(client, number, { nowMs, token: newToken(), linked });
      if (skipped) {
        report.skipped.push({ number, reason: skipped });
      } else {
        report.taken.push(number);
      }
    } catch (error) {
      report.failed.push({ number, error: errorMessage(error) });
    }
  }
  return report;
};

export type TakePrReport =
  | { status: "taken"; number: number; dispatchedAt: string }
  | { status: "skipped"; number: number; reason: string };

/**
 * Reserves a stale pull request for one takeover session, as `take` reserves an issue, so of two
 * checks listing the same pull request only one starts a session. The marker answers nothing: once
 * it is `DISPATCH_TIMEOUT_HOURS` old with no owner activity after it, `stale` lists the pull request
 * again, so a session that never started is retried.
 */
export const takePr = (
  client: Pick<GitHubRestClient, "listIssueComments" | "postIssueComment">,
  number: number,
  nowMs: number,
  token: string = randomUUID(),
): TakePrReport =>
  reserve(client, number, nowMs, token)
    ? { status: "taken", number, dispatchedAt: new Date(nowMs).toISOString() }
    : { status: "skipped", number, reason: RESERVED_ELSEWHERE };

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
 * Whether an agent session wrote a comment, review, or reply: it ends with the agent footer and a
 * trusted repository author posted it. Anyone can type the footer, so an untrusted author's footer
 * is outside activity, as an untrusted dispatch marker is.
 */
const isOwnerText = (body: string | null | undefined, authorAssociation: string): boolean =>
  TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation) && isAgentAuthored(body);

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
const latestOwnerTextMs = ({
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

type OutsideEvent = { at: number; waitMs: number };

/**
 * The comments, reviews, and replies after `afterMs` that someone other than the owner wrote and
 * that need an answer, each with how long it may wait. A bot's summaries, walkthroughs, and edits
 * need none; only its review that requests changes, or its comment in a thread nobody resolved,
 * does. A trusted human waits `HUMAN_COMMENT_WAIT_HOURS`, everything else `DISPATCH_TIMEOUT_HOURS`.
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
            ? r.state === "CHANGES_REQUESTED"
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
 * only as a `CHANGES_REQUESTED` review or a comment in an unresolved review thread; its issue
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

      const ownerMs = Math.max(
        headMs,
        latestOwnerTextMs({ comments, reviews, replies }) ?? Number.NEGATIVE_INFINITY,
      );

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
      const takeoverMs = latestDispatchMs(comments);
      const reserved =
        takeoverMs !== null && takeoverMs > ownerMs && nowMs - takeoverMs <= DISPATCH_TIMEOUT_MS;
      return oldest && !reserved
        ? [
            {
              number: pr.number,
              headRefName: pr.headRefName,
              issueNumber: extractLinkedIssueNumbers(pr.body)[0] ?? null,
              reason: oldest.reason,
            },
          ]
        : [];
    });

/**
 * The label that tells the maintainer how to review a pull request: `agent:skim` when its diff is
 * a Tier 1 change, and `agent:read` otherwise, always for a diff that touches a protected path.
 */
export const reviewLabelFor = (paths: readonly string[]) =>
  classifyProposalTier({ paths, ambiguous: false }).tier === 1
    ? AGENT_LABELS.skim
    : AGENT_LABELS.read;

export type OpenPrOutcome = {
  status: "reused" | "created";
  number: number;
  url: string;
  headRefName: string;
  reviewLabel: typeof AGENT_LABELS.skim | typeof AGENT_LABELS.read;
};

/**
 * Reads an issue or pull request with its comments. `dispatchedAt` is its current dispatch: for a
 * pull request, the takeover marker `take-pr` posted, which a takeover session compares with its own.
 */
const readIssue = (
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

/**
 * The review labels of the open pull request `open-pr` would reuse, after checking that it closes
 * the same issue as the new body: a branch's pull request for another issue is never relabeled.
 */
const readReusablePrLabels = (
  client: Pick<GitHubRestClient, "getPull">,
  prNumber: number,
  issueNumber: number,
): readonly string[] => {
  const existing = client.getPull(prNumber);
  const closes = extractLinkedIssueNumbers(existing.body);
  if (closes.length !== 1 || closes[0] !== issueNumber) {
    throw new Error(
      `Refusing to reuse pull request #${prNumber}: its body does not close exactly #${issueNumber}, which the new body does.`,
    );
  }
  return existing.labels;
};

/**
 * Refuses to open a pull request for an issue this session no longer owns: the issue must be open,
 * still `agent:in-progress`, and its current dispatch must be the one the session noted. A session
 * whose dispatch expired and was released or taken again must stop instead.
 */
const assertOwnsDispatch = (
  client: Pick<GitHubRestClient, "getIssue" | "listIssueComments">,
  issueNumber: number,
  dispatchedAt: string | undefined,
): void => {
  if (!dispatchedAt) {
    throw new Error(
      `No open pull request from this head closes #${issueNumber}, and creating one needs --dispatched-at, the dispatchedAt this session was given; a shepherd rerun omits it, so stop and leave a closed pull request closed.`,
    );
  }
  const issue = readIssue(client, issueNumber);
  const owned =
    issue.state === "OPEN" &&
    issue.labels.includes(AGENT_LABELS.inProgress) &&
    issue.dispatchedAt !== null &&
    Date.parse(issue.dispatchedAt) === Date.parse(dispatchedAt);
  if (!owned) {
    throw new Error(
      `Issue #${issueNumber} is no longer this session's (state ${issue.state}, dispatchedAt ${issue.dispatchedAt ?? "none"}, labels ${issue.labels.join(", ") || "none"}); stop without opening a pull request.`,
    );
  }
};

/**
 * Reuses the open pull request from `head` into `base`, or creates one, then labels it `agent:pr`
 * and for the review effort its diff needs. Refuses a body that closes no issue, a diff that edits
 * an applied migration, reusing a pull request that closes a different issue, and creating one for
 * an issue whose current dispatch is not `dispatchedAt`; each refusal comes before any write. A
 * pull request left unlabeled is reported through `warn` before the labeling error is rethrown,
 * because the dispatcher would otherwise never see it.
 */
export const openAgentPr = (
  client: Pick<
    GitHubRestClient,
    | "findOpenPull"
    | "createPull"
    | "addLabels"
    | "removeLabel"
    | "getPull"
    | "getIssue"
    | "listIssueComments"
  >,
  {
    dispatchedAt,
    ...pull
  }: { title: string; head: string; base: string; body: string; dispatchedAt?: string },
  changedFiles: readonly ChangedFile[],
  warn: (line: string) => void,
): OpenPrOutcome => {
  const [issueNumber, ...otherIssues] = extractLinkedIssueNumbers(pull.body);
  if (issueNumber === undefined || otherIssues.length > 0) {
    throw new Error(
      "The pull request body must link exactly one issue, its own, with `Closes #<issue-number>`.",
    );
  }
  const migrationEdits = findAppliedMigrationEdits(changedFiles);
  if (migrationEdits.length > 0) {
    throw new Error(`Refusing to open a pull request.\n${migrationEdits.join("\n")}`);
  }
  const existingPr = client.findOpenPull(pull);
  // The pull request's own required verification record does not change how it is reviewed.
  const ownRecord = existingPr ? `verifications/${existingPr.number}.md` : null;
  const reviewLabel = reviewLabelFor(
    changedFiles.map((file) => file.path).filter((path) => path !== ownRecord),
  );
  const existingLabels = existingPr
    ? readReusablePrLabels(client, existingPr.number, issueNumber)
    : [];
  if (!existingPr) {
    assertOwnsDispatch(client, issueNumber, dispatchedAt);
  }
  const pr = existingPr ?? client.createPull(pull);
  try {
    client.addLabels(pr.number, [AGENT_LABELS.pr, reviewLabel]);
  } catch (error) {
    warn(
      JSON.stringify({
        status: "created_unlabeled",
        number: pr.number,
        url: pr.url,
        headRefName: pr.headRefName,
      }),
    );
    throw error;
  }
  // A session whose dispatch was released and retaken still owns the issue its pull request closes.
  client.addLabels(issueNumber, [AGENT_LABELS.inProgress]);
  const otherLabel = reviewLabel === AGENT_LABELS.skim ? AGENT_LABELS.read : AGENT_LABELS.skim;
  if (existingLabels.includes(otherLabel)) {
    client.removeLabel(pr.number, otherLabel);
  }
  return {
    status: existingPr ? "reused" : "created",
    number: pr.number,
    url: pr.url,
    headRefName: pr.headRefName,
    reviewLabel,
  };
};

const ESCALATION_PREFIX = "Escalating to human: ";

const escalate = (client: GitHubRestClient, number: number, reason: string) => {
  client.addLabels(number, [AGENT_LABELS.needsHuman]);
  client.postIssueComment(number, withAgentFooter(`${ESCALATION_PREFIX}${reason}`));
};

/** The reason in the latest escalation comment an agent session posted, or undefined. */
export const latestEscalationReason = (comments: readonly IssueComment[]): string | undefined => {
  const reason = comments
    .filter((comment) => isOwnerText(comment.body, comment.authorAssociation))
    .toSorted((a, b) => b.id - a.id)
    .map((comment) => stripAgentFooter(comment.body))
    .find((text) => text.startsWith(ESCALATION_PREFIX))
    ?.slice(ESCALATION_PREFIX.length);
  return reason === undefined ? undefined : compactReason(reason);
};

type ListedIssue = ReturnType<GitHubRestClient["listOpenIssues"]>[number];

/** A desk line for `issue`, or the error that kept its detail from being read. */
const deskItem = (
  issue: Pick<ListedIssue, "number" | "title">,
  detail?: () => string | undefined,
) => {
  try {
    const text = detail?.();
    return { number: issue.number, title: issue.title, ...(text ? { detail: text } : {}) };
  } catch (error) {
    return {
      number: issue.number,
      title: issue.title,
      error: errorMessage(error),
    };
  }
};

/** Open issues and pull requests that wait on the maintainer's answer, by number. */
const readNeedsAnswer = (client: GitHubRestClient): DeskItem[] => {
  const waiting = new Map<number, { issue: ListedIssue; tags: string[] }>();

  const add = (issue: ListedIssue, tag: string) => {
    const entry = waiting.get(issue.number) ?? { issue, tags: [] };
    entry.tags.push(tag);
    waiting.set(issue.number, entry);
  };

  client.listOpenIssues(AGENT_LABELS.needsHuman).forEach((issue) => add(issue, "needs human"));
  notPullRequests(client.listOpenIssues(AGENT_LABELS.design)).forEach((issue) =>
    add(issue, "design"),
  );
  notPullRequests(client.listOpenIssues(AGENT_LABELS.proposed)).forEach((issue) =>
    add(issue, "proposed"),
  );
  return [...waiting.values()]
    .toSorted((a, b) => a.issue.number - b.issue.number)
    .map(({ issue, tags }) =>
      deskItem(issue, () => {
        const reason = tags.includes("needs human")
          ? latestEscalationReason(client.listIssueComments(issue.number))
          : undefined;
        return tags
          .map((tag) => (tag === "needs human" && reason ? `${tag}: ${reason}` : tag))
          .join(", ");
      }),
    );
};

/**
 * Open, non-draft agent pull requests without a confirmed merge conflict whose `verify` passed on
 * the head and that wait for no answer.
 */
const readReadyToMerge = (
  client: GitHubRestClient,
  openAgentIssues: readonly ListedIssue[],
): { skim: DeskItem[]; read: DeskItem[] } => {
  const ready = { skim: [] as DeskItem[], read: [] as DeskItem[] };
  const candidates = onlyPullRequests(openAgentIssues)
    .filter((pr) => !pr.labels.includes(AGENT_LABELS.needsHuman))
    .toSorted((a, b) => a.number - b.number);
  for (const pr of candidates) {
    const group = reviewKindOf(pr.labels) === "skim" ? ready.skim : ready.read;
    try {
      const { headSha, draft, mergeable } = client.getPull(pr.number);
      // A conflict GitHub has confirmed blocks the merge; `null` (not yet computed) does not.
      const canMerge = !draft && mergeable !== false;
      if (
        canMerge &&
        hasPassedRequiredCheck(normalizeRestChecks(client.listCommitChecks(headSha)))
      ) {
        group.push(deskItem(pr));
      }
    } catch (error) {
      group.push({
        number: pr.number,
        title: pr.title,
        error: errorMessage(error),
      });
    }
  }
  return ready;
};

/** Issues closed as not planned with `wontfix` in the last `RECENT_REJECTION_DAYS`, newest first. */
const readRecentRejections = (client: GitHubRestClient, nowMs: number): DeskItem[] => {
  const sinceMs = nowMs - RECENT_REJECTION_MS;
  return notPullRequests(
    client.listClosedIssues(AGENT_LABELS.wontfix, new Date(sinceMs).toISOString()),
  )
    .filter(
      (issue) => issue.stateReason === "not_planned" && Date.parse(issue.closedAt ?? "") >= sinceMs,
    )
    .toSorted((a, b) => Date.parse(b.closedAt ?? "") - Date.parse(a.closedAt ?? ""))
    .map((issue) =>
      deskItem(issue, () =>
        extractLatestTrustedRejectionReason(client.listIssueComments(issue.number)),
      ),
    );
};

/** What the maintainer touched on a merged pull request and on the issue it closes. */
const countTouchesOf = (client: GitHubRestClient, pr: ListedIssue): number => {
  const closes = extractLinkedIssueNumbers(pr.body)[0];
  return countMaintainerTouches({
    comments: client.listIssueComments(pr.number),
    reviews: client.listReviews(pr.number),
    reviewComments: client.listReviewComments(pr.number),
    issueComments: closes === undefined ? null : client.listIssueComments(closes),
    pullCreatedAtMs: Date.parse(pr.createdAt),
  });
};

/** The agent pull requests opened at or after `pilotStartedAt`, with the touches of merged ones. */
const readPilotPrs = (
  client: GitHubRestClient,
  openAgentIssues: readonly ListedIssue[],
  pilotStartedAt: string,
): PilotPr[] => {
  const startedMs = Date.parse(pilotStartedAt);
  const seen = new Set<number>();
  const listed = [
    ...onlyPullRequests(openAgentIssues),
    ...onlyPullRequests(client.listClosedIssues(AGENT_LABELS.pr, pilotStartedAt)),
  ].filter(
    (pr) => Date.parse(pr.createdAt) >= startedMs && !seen.has(pr.number) && seen.add(pr.number),
  );
  return listed
    .toSorted((a, b) => a.number - b.number)
    .map((pr): PilotPr => {
      const state = pr.mergedAt !== null ? "merged" : pr.state === "open" ? "open" : "closed";
      const kind = reviewKindOf(pr.labels);
      const base = {
        number: pr.number,
        title: pr.title,
        state,
        kind,
        badMerge: pr.labels.includes(AGENT_LABELS.badMerge),
        touches: null,
      } as const;
      if (state !== "merged") {
        return base;
      }
      // Line counts are only tracked, so a failed file listing leaves them out without
      // touching the touch count the auto-merge gate depends on.
      let withLines: PilotPr = base;
      try {
        const changes = client.listPullFileChanges(pr.number);
        withLines = changes ? { ...base, lines: countPullLines(changes) } : base;
      } catch {
        withLines = base;
      }
      if (kind === "other") {
        return withLines;
      }
      try {
        return { ...withLines, touches: countTouchesOf(client, pr) };
      } catch (error) {
        return { ...withLines, error: errorMessage(error) };
      }
    });
};

/** Skipped-finding lines in the scout's state comments written since the pilot started. */
const countSkippedFindings = (client: GitHubRestClient, pilotStartedAt: string): number => {
  const comments = client.listIssueComments(SCOUT_STATE_ISSUE_NUMBER);
  const chain = winningChain(readStateLinks(comments));
  return readSkippedLines(
    comments.filter((comment) => Date.parse(comment.createdAt) >= Date.parse(pilotStartedAt)),
    chain,
  ).length;
};

export type DeskReport = Pick<
  Desk,
  "pilotStartedAt" | "needsAnswer" | "readyToMerge" | "recentlyRejected" | "measures" | "body"
> & {
  /** Whether the desk issue was written, or only reported. */
  applied: boolean;
  desk: { number: number | null; action: "create" | "update" | "none" };
  /** Other open `agent:desk` issues; only the lowest-numbered is kept up to date. */
  duplicates: number[];
  /** Pilot pull requests whose touches could not be read. */
  unreadablePrs: DeskItem[];
  /** Set once, when the desk is created: REST cannot pin an issue. */
  pin?: string;
  gatePassed: boolean;
  /** Whether the desk issue carries `agent:auto-merge`, the maintainer's opt-in. */
  autoMergeSwitch: boolean;
};

/**
 * Rewrites the agent desk: what needs the maintainer and the pilot measures. Finds the open
 * `agent:desk` issue, creates it when there is none, and replaces its body only when the rendered
 * body changed. Without `apply`, only reports. An item that cannot be read is listed with its
 * error, but a failure to list or write is thrown.
 */
export const updateDesk = (
  client: GitHubRestClient,
  { apply, nowMs }: { apply: boolean; nowMs: number },
): DeskReport => {
  const [existing, ...duplicates] = notPullRequests(
    client.listOpenIssues(AGENT_LABELS.desk),
  ).toSorted((a, b) => a.number - b.number);
  const pilotStartedAt = existing
    ? readPilotStartedAt(existing.body, existing.createdAt)
    : new Date(nowMs).toISOString();
  const openAgentPrs = client.listOpenIssues(AGENT_LABELS.pr);
  const ready = readReadyToMerge(client, openAgentPrs);
  const desk = buildDesk({
    pilotStartedAt,
    nowMs,
    needsAnswer: readNeedsAnswer(client),
    readySkim: ready.skim,
    readyRead: ready.read,
    rejected: readRecentRejections(client, nowMs),
    pilotPrs: readPilotPrs(client, openAgentPrs, pilotStartedAt),
    skippedFindings: countSkippedFindings(client, pilotStartedAt),
    autoMergeSwitch: existing?.labels.includes(AGENT_LABELS.autoMerge) ?? false,
  });
  const report: DeskReport = {
    applied: apply,
    pilotStartedAt,
    needsAnswer: desk.needsAnswer,
    readyToMerge: desk.readyToMerge,
    recentlyRejected: desk.recentlyRejected,
    measures: desk.measures,
    unreadablePrs: desk.unreadablePrs,
    gatePassed: desk.gatePassed,
    autoMergeSwitch: desk.autoMergeSwitch,
    desk: {
      number: existing?.number ?? null,
      action: !existing ? "create" : deskBodyChanged(existing.body, desk.body) ? "update" : "none",
    },
    duplicates: duplicates.map((issue) => issue.number),
    body: desk.body,
  };
  if (apply && !existing) {
    const created = client.createIssue({
      title: DESK_TITLE,
      body: desk.body,
      labels: [AGENT_LABELS.desk],
    });
    report.desk.number = created.number;
    report.pin = PIN_NOTE;
  } else if (apply && existing && report.desk.action === "update") {
    client.updateIssueBody(existing.number, desk.body);
  }
  return report;
};

/**
 * Why `pull` may not auto-merge, or null. A pull request with auto-merge on counts a failed read as
 * a reason, so the check never leaves auto-merge on for one it could not judge.
 */
const readAutoMergeBlocker = (
  client: GitHubRestClient,
  pull: ReturnType<GitHubRestClient["getPull"]>,
): string | null => {
  try {
    return autoMergeBlocker(pull, () => {
      const checks = client.listCommitChecks(pull.headSha);
      const comments = client.listIssueComments(pull.number);
      const reviews = client.listReviews(pull.number);
      const reviewComments = client.listReviewComments(pull.number);
      return {
        files: client.listPullFiles(pull.number),
        checks: normalizeRestChecks(checks),
        comments,
        reviews,
        reviewComments,
        headMs: Date.parse(client.getCommitDate(pull.headSha)),
        // A run without a date counts as finishing after everything, so it holds the pull request.
        checksDoneMs: checks.checkRuns.length
          ? Math.max(
              ...checks.checkRuns.map((run) => Date.parse(run.completedAt ?? "") || Infinity),
            )
          : null,
        ownerTextMs: latestOwnerTextMs({ comments, reviews, replies: reviewComments }),
        takeoverMs: latestDispatchMs(comments),
      };
    });
  } catch (error) {
    if (!pull.autoMerge) {
      throw error;
    }
    return `its eligibility could not be read (${errorMessage(error)})`;
  }
};

/**
 * The notes for a pull request that could not be read: its auto-merge state is unknown, so with
 * `apply` turn it off rather than trust it was off, noting a failure of that too.
 */
const turnOffUnreadable = (
  client: GitHubRestClient,
  { number, apply, error }: { number: number; apply: boolean; error: unknown },
): string[] => {
  const notes = [`auto-merge #${number} failed: ${errorMessage(error)}`];
  if (apply) {
    try {
      client.disableAutoMerge(number);
    } catch (disableError) {
      notes.push(`auto-merge #${number} could not be turned off: ${errorMessage(disableError)}`);
    }
  }
  return notes;
};

/**
 * Settles auto-merge for one pull request, writing only with `apply`: the note for a change it
 * made, and whether `blockedBy` alone kept a qualifying pull request from it. While `blockedBy` is
 * set, auto-merge goes off before anything else is read, so no failed read can leave it on. A pull
 * request that cannot be read at all gets auto-merge turned off too, blind, with a note for each failure.
 */
const settleAutoMerge = (
  client: GitHubRestClient,
  { number, apply, blockedBy }: { number: number; apply: boolean; blockedBy: string | null },
): { notes: string[]; heldBack: boolean } => {
  let pull: ReturnType<GitHubRestClient["getPull"]>;
  try {
    pull = client.getPull(number);
  } catch (error) {
    return { notes: turnOffUnreadable(client, { number, apply, error }), heldBack: false };
  }
  const blocker = pull.autoMerge && blockedBy !== null ? null : readAutoMergeBlocker(client, pull);
  const reason = blocker ?? blockedBy;
  if (reason === null && !pull.autoMerge) {
    if (apply) {
      client.enableAutoMerge(number);
    }
    return { notes: [`auto-merge on #${number}`], heldBack: false };
  }
  if (reason !== null && pull.autoMerge) {
    if (apply) {
      client.disableAutoMerge(number);
    }
    return { notes: [`auto-merge off #${number}: ${reason}`], heldBack: false };
  }
  return { notes: [], heldBack: reason !== null && blocker === null };
};

/**
 * Turns GitHub squash auto-merge on for each open `agent:pr` pull request that qualifies for Tier 1,
 * and off for each that has it on but does not qualify, or while `blockedBy` (why the switch or the
 * gate holds everything back) is set. Returns one note per change, one when `blockedBy` holds back
 * pull requests that would otherwise qualify, and one per pull request that could not be read or
 * changed. Without `apply`, reports the same and writes nothing.
 */
export const applyAutoMerge = (
  client: GitHubRestClient,
  { apply, blockedBy }: { apply: boolean; blockedBy: string | null },
): string[] => {
  const notes: string[] = [];
  let heldBack = 0;
  for (const { number } of onlyPullRequests(client.listOpenIssues(AGENT_LABELS.pr))) {
    try {
      const settled = settleAutoMerge(client, { number, apply, blockedBy });
      heldBack += settled.heldBack ? 1 : 0;
      notes.push(...settled.notes);
    } catch (error) {
      notes.push(`auto-merge #${number} failed: ${errorMessage(error)}`);
    }
  }
  if (heldBack > 0) {
    notes.push(`auto-merge not applied to ${heldBack} qualifying pull request(s): ${blockedBy}.`);
  }
  return notes;
};

type QueueCommandOptions = {
  issue: { issueNumber: number };
  ready: Record<never, never>;
  take: { issueNumbers: number[] };
  "take-pr": { prNumber: number };
  sweep: { apply: boolean };
  stale: Record<never, never>;
  desk: { apply: boolean };
  check: { apply: boolean };
  "open-pr": {
    title: string;
    head: string;
    base: string;
    bodyFile?: string;
    body: string;
    dispatchedAt?: string;
  };
  escalate: { targetNumber: number; reason: string };
};

export type QueueCommandName = keyof QueueCommandOptions;

type QueueCommandOf<C extends QueueCommandName> = { command: C } & QueueCommandOptions[C];

export type QueueCommand = { [C in QueueCommandName]: QueueCommandOf<C> }[QueueCommandName];

const ISSUE_USAGE = "Usage: queue.ts issue <issue-or-pr-number>";
const READY_USAGE = "Usage: queue.ts ready";
const TAKE_USAGE = "Usage: queue.ts take <issue-number> [<issue-number>...]";
const TAKE_PR_USAGE = "Usage: queue.ts take-pr <pr-number>";
const SWEEP_USAGE = "Usage: queue.ts sweep [--apply]";
const STALE_USAGE = "Usage: queue.ts stale";
const DESK_USAGE = "Usage: queue.ts desk [--apply]";
const CHECK_USAGE = "Usage: queue.ts check [--apply]";
const OPEN_PR_USAGE =
  "Usage: queue.ts open-pr --title <title> --head <branch> [--base main] (--body-file <path> | --body <text>) [--dispatched-at <time>]";
const ESCALATE_USAGE = "Usage: queue.ts escalate <issue-or-pr-number> --reason <text>";

/** Reads the command's single positional as a whole number, so "12abc" is an error rather than #12. */
const readNumberPositional = (positionals: readonly string[], name: string, usage: string) => {
  const [raw, ...extra] = positionals;
  if (raw === undefined || extra.length > 0) {
    throw new Error(usage);
  }
  return parseWholeNumber(raw, `<${name}>`);
};

const parseTakeArgs = (args: readonly string[]): QueueCommand => {
  const { positionals } = parseCliArgs(args, {
    options: {},
    usage: TAKE_USAGE,
    allowPositionals: true,
  });
  if (positionals.length === 0) {
    throw new Error(TAKE_USAGE);
  }
  return {
    command: "take",
    issueNumbers: positionals.map((raw) => parseWholeNumber(raw, "<issue-number>")),
  };
};

const parseOpenPrArgs = (args: readonly string[]): QueueCommand => {
  const { values } = parseCliArgs(args, {
    options: {
      title: { type: "string" },
      head: { type: "string" },
      base: { type: "string" },
      "body-file": { type: "string" },
      body: { type: "string" },
      "dispatched-at": { type: "string" },
    },
    usage: OPEN_PR_USAGE,
  });
  const dispatchedAt = values["dispatched-at"];
  const bodyFile = values["body-file"];
  // Exactly one body source: an explicit `--body=` may be empty, but a missing body may not.
  const hasOneBodySource = (bodyFile === undefined) !== (values.body === undefined);
  if (!values.title || !values.head || !hasOneBodySource || bodyFile === "") {
    throw new Error(OPEN_PR_USAGE);
  }
  return {
    command: "open-pr",
    title: values.title,
    head: values.head,
    base: values.base ?? "main",
    ...(bodyFile === undefined ? {} : { bodyFile }),
    body: values.body ?? "",
    ...(dispatchedAt === undefined ? {} : { dispatchedAt }),
  };
};

const parseEscalateArgs = (args: readonly string[]): QueueCommand => {
  const { values, positionals } = parseCliArgs(args, {
    options: { reason: { type: "string" } },
    usage: ESCALATE_USAGE,
    allowPositionals: true,
  });
  const targetNumber = readNumberPositional(positionals, "issue-or-pr-number", ESCALATE_USAGE);
  const reason = values.reason?.trim();
  if (!reason) {
    throw new Error(ESCALATE_USAGE);
  }
  return { command: "escalate", targetNumber, reason };
};

/** Validates a queue command line before any GitHub call, so a typo acts on nothing. */
export const parseQueueArgs = (args: readonly string[]): QueueCommand => {
  const [command, ...rest] = stripLeadingSeparator(args);
  switch (command) {
    case "issue": {
      const { positionals } = parseCliArgs(rest, {
        options: {},
        usage: ISSUE_USAGE,
        allowPositionals: true,
      });
      return {
        command,
        issueNumber: readNumberPositional(positionals, "issue-or-pr-number", ISSUE_USAGE),
      };
    }
    case "ready":
      parseCliArgs(rest, { options: {}, usage: READY_USAGE });
      return { command };
    case "take":
      return parseTakeArgs(rest);
    case "take-pr": {
      const { positionals } = parseCliArgs(rest, {
        options: {},
        usage: TAKE_PR_USAGE,
        allowPositionals: true,
      });
      return {
        command,
        prNumber: readNumberPositional(positionals, "pr-number", TAKE_PR_USAGE),
      };
    }
    case "sweep": {
      const { values } = parseCliArgs(rest, {
        options: { apply: { type: "boolean" } },
        usage: SWEEP_USAGE,
      });
      return { command, apply: values.apply ?? false };
    }
    case "stale":
      parseCliArgs(rest, { options: {}, usage: STALE_USAGE });
      return { command };
    case "desk": {
      const { values } = parseCliArgs(rest, {
        options: { apply: { type: "boolean" } },
        usage: DESK_USAGE,
      });
      return { command, apply: values.apply ?? false };
    }
    case "check": {
      const { values } = parseCliArgs(rest, {
        options: { apply: { type: "boolean" } },
        usage: CHECK_USAGE,
      });
      return { command, apply: values.apply ?? false };
    }
    case "open-pr":
      return parseOpenPrArgs(rest);
    case "escalate":
      return parseEscalateArgs(rest);
    default:
      throw new Error(
        `Unknown queue command "${command ?? ""}". Expected "issue", "ready", "take", "take-pr", "sweep", "stale", "desk", "check", "open-pr", or "escalate".`,
      );
  }
};

/** The GitHub operations and side effects a queue command may use. */
export type QueueDeps = {
  client: GitHubRestClient;
  now: () => number;
  readFile: (path: string) => string;
  /** Lists what the local branch `head`, the one `open-pr` publishes, changes from `origin/<base>`. */
  changedFiles: (base: string, head: string) => ChangedFile[];
  /** Writes a diagnostic line to standard error. */
  warn: (line: string) => void;
  /** The scout's git and state ports, built only when `check` asks for the scout's runs. */
  scoutPorts: () => ScoutPorts;
};

/** Why auto-merge is held back for every pull request, or null when the switch is on and the gate passed. */
const autoMergeBlockedBy = (desk: { autoMergeSwitch: boolean; gatePassed: boolean } | null) =>
  desk?.autoMergeSwitch !== true
    ? `the desk issue does not carry ${AGENT_LABELS.autoMerge}`
    : desk.gatePassed
      ? null
      : "the Tier 1 gate has not passed";

/**
 * Everything the scheduled check does except starting sessions, in the order its protocol always
 * ran. Reads the scout's runs through `scout.ts`'s own functions, which fetch `origin/main` first.
 */
const runDispatchCheck = (
  { apply }: { apply: boolean },
  { client, now, scoutPorts, warn }: QueueDeps,
): CheckReport =>
  runCheck(
    {
      now,
      sweep: (applied) => sweepDispatches(client, { apply: applied, nowMs: now() }),
      stale: () => findStalePrs(client, now(), warn),
      takePr: (number) => takePr(client, number, now()),
      closedTags: () => closedAgentTags(client, now()),
      ready: () => buildReadyReport(client),
      take: (numbers) => takeIssues(client, numbers, now()),
      scoutDue: () => buildDue(scoutPorts()),
      scoutStart: (runIds) => startRuns(scoutPorts(), { runIds }),
      desk: (applied) => updateDesk(client, { apply: applied, nowMs: now() }),
      autoMerge: (state, applied) =>
        applyAutoMerge(client, { apply: applied, blockedBy: autoMergeBlockedBy(state) }),
    },
    { apply },
  );

type QueueCommandHandler<C extends QueueCommandName> = {
  /** Prints the result as indented JSON for agents to read, rather than one line for logs. */
  pretty?: true;
  run: (command: QueueCommandOf<C>, deps: QueueDeps) => unknown;
};

const QUEUE_COMMANDS: { [C in QueueCommandName]: QueueCommandHandler<C> } = {
  issue: { pretty: true, run: ({ issueNumber }, { client }) => readIssue(client, issueNumber) },
  ready: { pretty: true, run: (_command, { client }) => buildReadyReport(client) },
  take: {
    run: ({ issueNumbers }, { client, now }) => takeIssues(client, issueNumbers, now()),
  },
  "take-pr": { run: ({ prNumber }, { client, now }) => takePr(client, prNumber, now()) },
  sweep: {
    pretty: true,
    run: ({ apply }, { client, now }) => sweepDispatches(client, { apply, nowMs: now() }),
  },
  stale: {
    pretty: true,
    run: (_command, { client, now, warn }) => ({ prs: findStalePrs(client, now(), warn) }),
  },
  desk: {
    pretty: true,
    run: ({ apply }, { client, now }) => updateDesk(client, { apply, nowMs: now() }),
  },
  check: { pretty: true, run: (command, deps) => runDispatchCheck(command, deps) },
  "open-pr": {
    run: (
      { title, head, base, bodyFile, body, dispatchedAt },
      { client, readFile, changedFiles, warn },
    ) =>
      openAgentPr(
        client,
        {
          title,
          head,
          base,
          body: bodyFile ? readFile(bodyFile) : body,
          ...(dispatchedAt === undefined ? {} : { dispatchedAt }),
        },
        changedFiles(base, head),
        warn,
      ),
  },
  escalate: {
    run: ({ targetNumber, reason }, { client }) => {
      escalate(client, targetNumber, reason);
      return { status: "escalated", number: targetNumber };
    },
  },
};

/** Runs a parsed queue command and returns the JSON line or document it prints. */
export const runQueueCommand = <C extends QueueCommandName>(
  command: QueueCommandOf<C>,
  deps: QueueDeps,
): string => {
  const handler: QueueCommandHandler<C> = QUEUE_COMMANDS[command.command];
  const result = handler.run(command, deps);
  return handler.pretty ? JSON.stringify(result, null, 2) : JSON.stringify(result);
};

const runCli = () => {
  const command = parseQueueArgs(process.argv.slice(2));
  const output = runQueueCommand(command, {
    client: createGitHubRestClient({ repoRoot: REPO_ROOT }),
    now: Date.now,
    readFile: (path) => readFileSync(path, "utf8"),
    changedFiles: (base, head) => readChangedFiles(REPO_ROOT, `origin/${base}...${head}`),
    warn: console.error,
    scoutPorts: () => createScoutPorts(REPO_ROOT),
  });
  console.log(output);
};

if (import.meta.main) {
  runCli();
}
