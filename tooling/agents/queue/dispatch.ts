import { randomUUID } from "node:crypto";

import { errorMessage } from "../../cli.ts";
import { AGENT_LABELS, extractLinkedIssueNumbers } from "../../verification/agent-policy.ts";
import type { GitHubRestClient, IssueComment } from "../github.ts";
import { areaForPath } from "../scout/runs.ts";
import {
  type ListedItem,
  MAX_OPEN_AGENT_PRS,
  areasOfIssue,
  notPullRequests,
  onlyPullRequests,
  currentDispatch,
  formatDispatchComment,
  isDispatchHeld,
  unique,
} from "./dispatch-state.ts";
import { latestPullOwnerMs } from "./stale.ts";

/** Labels that keep an `agent:ready` issue from being dispatched. */
const NOT_DISPATCHABLE_LABELS = [
  AGENT_LABELS.inProgress,
  AGENT_LABELS.needsHuman,
  AGENT_LABELS.design,
  AGENT_LABELS.proposed,
  AGENT_LABELS.wontfix,
] as const;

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

export const linkedIssueNumbers = (prs: readonly Pick<ListedItem, "body">[]): Set<number> =>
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

export const buildReadyReport = (client: GitHubRestClient): ReadyReport =>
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
 * younger than `DISPATCH_TIMEOUT_HOURS` holds it. A takeover replacing an answered dispatch names
 * that marker so rivals race for the same round. The reread confirms which reservation won.
 */
const reserve = (
  client: Pick<GitHubRestClient, "listIssueComments" | "postIssueComment">,
  number: number,
  nowMs: number,
  token: string,
  takeover?: {
    ownerMs: (comments: readonly IssueComment[]) => number;
    expectedCommentId?: number | null;
  },
): boolean => {
  const comments = client.listIssueComments(number);
  const holder = currentDispatch(comments);
  // A delayed check may see the new holder after that session has already answered.
  const expectedCommentId = takeover?.expectedCommentId;
  if (expectedCommentId !== undefined && expectedCommentId !== (holder?.commentId ?? null)) {
    return false;
  }
  let replaces: number | undefined;
  if (holder && isDispatchHeld(holder.takenAtMs, Number.NEGATIVE_INFINITY, nowMs)) {
    const ownerMs = takeover?.ownerMs(comments) ?? Number.NEGATIVE_INFINITY;
    if (isDispatchHeld(holder.takenAtMs, ownerMs, nowMs)) {
      return false;
    }
    replaces = holder.commentId;
  }
  client.postIssueComment(number, formatDispatchComment(nowMs, token, replaces));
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
 * checks listing the same pull request only one starts a session. Owner activity releases the
 * earlier takeover immediately. An unanswered reservation keeps its usual timeout.
 */
export const takePr = (
  client: Pick<
    GitHubRestClient,
    | "listIssueComments"
    | "postIssueComment"
    | "getPull"
    | "getCommitDate"
    | "listReviews"
    | "listReviewComments"
  >,
  number: number,
  nowMs: number,
  {
    token = randomUUID(),
    expectedCommentId,
  }: { token?: string; expectedCommentId?: number | null } = {},
): TakePrReport =>
  reserve(client, number, nowMs, token, {
    expectedCommentId,
    ownerMs: (comments) => {
      const pr = client.getPull(number);
      return latestPullOwnerMs(Date.parse(client.getCommitDate(pr.headSha)), {
        comments,
        reviews: client.listReviews(number),
        replies: client.listReviewComments(number),
      });
    },
  })
    ? { status: "taken", number, dispatchedAt: new Date(nowMs).toISOString() }
    : { status: "skipped", number, reason: RESERVED_ELSEWHERE };
