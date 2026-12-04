import { errorMessage } from "../../cli.ts";
import {
  AGENT_LABELS,
  withAgentFooter,
  stripAgentFooter,
  extractLinkedIssueNumbers,
} from "../../verification/agent-policy.ts";
import type { GitHubRestClient, IssueComment } from "../github.ts";
import { winningChain, readStateLinks, readSkippedLines } from "../scout/state-comments.ts";
import { SCOUT_STATE_ISSUE_NUMBER } from "../scout/state-marker.ts";
import { compactReason, extractLatestTrustedRejectionReason } from "../scout/tracked-issues.ts";
import { hasPassedRequiredCheck, normalizeRestChecks } from "./check-status.ts";
import {
  type DeskItem,
  reviewKindOf,
  RECENT_REJECTION_MS,
  countMaintainerTouches,
  type PilotPr,
  countPullLines,
  type Desk,
  readPilotStartedAt,
  buildDesk,
  deskBodyChanged,
  DESK_TITLE,
  PIN_NOTE,
} from "./desk.ts";
import { isOwnerText, notPullRequests, onlyPullRequests } from "./dispatch-state.ts";

const ESCALATION_PREFIX = "Escalating to human: ";

export const escalate = (client: GitHubRestClient, number: number, reason: string) => {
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
