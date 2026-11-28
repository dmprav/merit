import { readFileSync } from "node:fs";

import { z } from "zod";

import { parseCliArgs, parseWholeNumber, stripLeadingSeparator } from "../cli.ts";
import { REPO_ROOT } from "../paths.ts";
import {
  AGENT_LABELS,
  extractLinkedIssueNumbers,
  findAppliedMigrationEdits,
  parseProposalMarker,
  TRUSTED_AUTHOR_ASSOCIATIONS,
  type IssueCommentRecord,
} from "../verification/agent-policy.ts";
import { readChangedFiles, type ChangedFile } from "../verification/verification-record.ts";
import {
  createGitHubRestClient,
  type GitHubRestClient,
  type RestCheckRun,
  type RestCommitStatus,
} from "./github.ts";
import { classifyProposalTier } from "./proposal.ts";
import { areaForPath, MS_PER_HOUR } from "./scout/runs.ts";
import { extractLatestTrustedRejectionReason } from "./scout/tracked-issues.ts";

/** Open `agent:pr` pull requests, plus sessions yet to open one, that the pilot allows at once. */
export const MAX_OPEN_AGENT_PRS = 5;

/**
 * How long a dispatched issue may go without an open pull request, and a pull request without a
 * new head commit, before the dispatcher treats its session as gone.
 */
export const DISPATCH_TIMEOUT_HOURS = 6;

const DISPATCH_TIMEOUT_MS = DISPATCH_TIMEOUT_HOURS * MS_PER_HOUR;

const DISPATCH_MARKER_PATTERN = /<!--\s*merit-dispatch:\s*(\{[\s\S]*?\})\s*-->/;

const dispatchMarkerSchema = z.object({ takenAt: z.string().min(10) });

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

export const formatDispatchComment = (takenAtMs: number): string =>
  `Dispatched to a work session.\n\n<!-- merit-dispatch: ${JSON.stringify({ takenAt: new Date(takenAtMs).toISOString() })} -->`;

/** The latest `takenAt` of any dispatch marker a trusted repository author wrote, or null. */
export const latestDispatchMs = (comments: readonly IssueCommentRecord[]): number | null => {
  const times = comments.flatMap((comment) => {
    const raw = TRUSTED_AUTHOR_ASSOCIATIONS.has(comment.authorAssociation)
      ? DISPATCH_MARKER_PATTERN.exec(comment.body)?.[1]
      : undefined;
    if (!raw) {
      return [];
    }
    try {
      const parsed = dispatchMarkerSchema.safeParse(JSON.parse(raw));
      const takenAtMs = parsed.success ? Date.parse(parsed.data.takenAt) : Number.NaN;
      return Number.isNaN(takenAtMs) ? [] : [takenAtMs];
    } catch {
      return [];
    }
  });
  return times.length > 0 ? Math.max(...times) : null;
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
 * `MAX_OPEN_AGENT_PRS` open agent pull requests plus sessions yet to open one; an issue waits while
 * an open agent pull request changes a file in one of its areas, or while another in-progress
 * issue, or an issue listed before it, holds one of them.
 */
export const selectDispatchableIssues = ({
  ready,
  inProgress,
  openPrs,
  filesOfPr,
}: {
  ready: readonly ListedItem[];
  inProgress: readonly ListedItem[];
  openPrs: readonly ListedItem[];
  filesOfPr: (prNumber: number) => readonly string[];
}): ReadyReport => {
  const covered = linkedIssueNumbers(openPrs);
  const sessionsWithoutPr = inProgress.filter((issue) => !covered.has(issue.number)).length;
  const room = MAX_OPEN_AGENT_PRS - openPrs.length - sessionsWithoutPr;
  if (room <= 0) {
    return { status: "idle", reason: "pilot_cap" };
  }

  const busyAreas = new Set([
    ...openPrs.flatMap((pr) => filesOfPr(pr.number).map(areaForPath)),
    ...inProgress.flatMap((issue) => areasOfIssue(issue.body)),
  ]);
  const issues: DispatchableIssue[] = [];
  for (const issue of ready.toSorted((a, b) => a.number - b.number)) {
    const areas = areasOfIssue(issue.body);
    if (
      issues.length < room &&
      isDispatchable({ state: "open", labels: issue.labels }) &&
      !areas.some((area) => busyAreas.has(area))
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
    filesOfPr: (prNumber) => client.listPullFiles(prNumber),
  });

export type TakeReport = {
  taken: number[];
  skipped: Array<{ number: number; reason: string }>;
};

/**
 * Marks each issue as dispatched, after reading its labels again so an issue another check took,
 * or a maintainer held back, since `ready` listed it is skipped. The marker comment goes first: an
 * interrupted take then leaves an issue that is still ready, never one in progress without a time.
 */
export const takeIssues = (
  client: Pick<GitHubRestClient, "getIssue" | "postIssueComment" | "addLabels">,
  numbers: readonly number[],
  nowMs: number,
): TakeReport => {
  const report: TakeReport = { taken: [], skipped: [] };
  for (const number of unique(numbers)) {
    if (isDispatchable(client.getIssue(number))) {
      client.postIssueComment(number, formatDispatchComment(nowMs));
      client.addLabels(number, [AGENT_LABELS.inProgress]);
      report.taken.push(number);
    } else {
      report.skipped.push({ number, reason: "not dispatchable" });
    }
  }
  return report;
};

export type SweepReport = {
  /** Whether the changes were written, or only reported. */
  applied: boolean;
  /** Issues released because no pull request appeared before the timeout. */
  released: Array<{ number: number; takenAt: string }>;
  /** Issues rejected because their pull request was closed without merging. */
  rejected: Array<{ number: number; pullRequest: number; reason: string }>;
};

const CLOSED_WITHOUT_MERGE = "Closed without merging";

type InProgressIssue = { number: number; takenAtMs: number | null };

/** The closed, unmerged pull request that rejected the issue's current dispatch, if any. */
const findRejectingPr = (
  client: Pick<GitHubRestClient, "getPull">,
  issue: InProgressIssue,
  closedPrs: readonly ListedItem[],
): { number: number } | null => {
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
 * Settles dispatched issues whose session cannot finish them. An issue whose pull request was
 * closed without merging since it was taken is labeled `wontfix`, given the maintainer's closing
 * comment as its reason, and closed as not planned. An in-progress issue with no open pull request
 * linking it, whose latest dispatch is older than `DISPATCH_TIMEOUT_HOURS`, is released so `ready`
 * lists it again. Without `apply`, only reports what it would do.
 */
export const sweepDispatches = (
  client: GitHubRestClient,
  { apply, nowMs }: { apply: boolean; nowMs: number },
): SweepReport => {
  const inProgress: InProgressIssue[] = notPullRequests(
    client.listOpenIssues(AGENT_LABELS.inProgress),
  ).map((issue) => ({
    number: issue.number,
    takenAtMs: latestDispatchMs(client.listIssueComments(issue.number)),
  }));
  const report: SweepReport = { applied: apply, released: [], rejected: [] };
  if (inProgress.length === 0) {
    return report;
  }

  const openPrs = onlyPullRequests(client.listOpenIssues(AGENT_LABELS.pr));
  const covered = linkedIssueNumbers(openPrs);
  const firstTakenAtMs = Math.min(...inProgress.map((issue) => issue.takenAtMs ?? Infinity));
  const closedPrs = Number.isFinite(firstTakenAtMs)
    ? onlyPullRequests(
        client.listClosedIssues(AGENT_LABELS.pr, new Date(firstTakenAtMs).toISOString()),
      )
    : [];

  for (const issue of inProgress) {
    const rejectingPr = covered.has(issue.number)
      ? null
      : findRejectingPr(client, issue, closedPrs);
    if (rejectingPr) {
      const reason = extractLatestTrustedRejectionReason(
        client.listIssueComments(rejectingPr.number),
      );
      const comment = reason
        ? `${reason}\n\nPull request #${rejectingPr.number} was closed without merging.`
        : `${CLOSED_WITHOUT_MERGE} (pull request #${rejectingPr.number}).`;
      report.rejected.push({
        number: issue.number,
        pullRequest: rejectingPr.number,
        reason: reason ?? CLOSED_WITHOUT_MERGE,
      });
      if (apply) {
        client.addLabels(issue.number, [AGENT_LABELS.wontfix]);
        client.postIssueComment(issue.number, comment);
        client.removeLabel(issue.number, AGENT_LABELS.inProgress);
        client.closeIssueAsNotPlanned(issue.number);
      }
    } else if (
      !covered.has(issue.number) &&
      issue.takenAtMs !== null &&
      nowMs - issue.takenAtMs > DISPATCH_TIMEOUT_MS
    ) {
      report.released.push({
        number: issue.number,
        takenAt: new Date(issue.takenAtMs).toISOString(),
      });
      if (apply) {
        client.removeLabel(issue.number, AGENT_LABELS.inProgress);
      }
    }
  }
  return report;
};

export type StalePr = {
  number: number;
  headRefName: string;
  issueNumber: number | null;
  reason: string;
};

/** A review or review comment by someone other than the pull request's author, after `sinceMs`. */
const hasReviewActivityAfter = (
  client: Pick<GitHubRestClient, "listReviews" | "listReviewComments">,
  pr: { number: number; author: string | null },
  sinceMs: number,
): boolean => {
  const arrivedAfter = (at: string | null | undefined, author: string | null | undefined) =>
    author !== pr.author && Date.parse(at ?? "") > sinceMs;

  return (
    client
      .listReviews(pr.number)
      .some((review) => arrivedAfter(review.submittedAt, review.author)) ||
    client
      .listReviewComments(pr.number)
      .some((comment) => arrivedAfter(comment.created_at, comment.user?.login))
  );
};

/**
 * Lists open agent pull requests whose session looks gone: the head commit is older than
 * `DISPATCH_TIMEOUT_HOURS` and the required check failed on it, or a review arrived after it. A
 * pull request handed to a human, or one a takeover session marked as dispatched within that time,
 * is left alone. Reads only.
 */
export const findStalePrs = (client: GitHubRestClient, nowMs: number): StalePr[] =>
  onlyPullRequests(client.listOpenIssues(AGENT_LABELS.pr))
    .toSorted((a, b) => a.number - b.number)
    .filter((item) => !item.labels.includes(AGENT_LABELS.needsHuman))
    .flatMap((item): StalePr[] => {
      const pr = client.getPull(item.number);
      const headMs = Date.parse(client.getCommitDate(pr.headSha));
      const takeoverMs = latestDispatchMs(client.listIssueComments(pr.number));
      if (
        nowMs - headMs <= DISPATCH_TIMEOUT_MS ||
        (takeoverMs !== null && nowMs - takeoverMs <= DISPATCH_TIMEOUT_MS)
      ) {
        return [];
      }
      const reason = hasFailedRequiredCheck(
        normalizeRestChecks(client.listCommitChecks(pr.headSha)),
      )
        ? `${VERIFY_CHECK_NAME} failed on ${pr.headSha.slice(0, 7)}`
        : hasReviewActivityAfter(client, pr, headMs)
          ? "review activity after the head commit"
          : null;
      return reason
        ? [
            {
              number: pr.number,
              headRefName: pr.headRefName,
              issueNumber: extractLinkedIssueNumbers(pr.body)[0] ?? null,
              reason,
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
 * Reuses the open pull request from `head` into `base`, or creates one, then labels it `agent:pr`
 * and for the review effort its diff needs. Refuses a body that closes no issue and a diff that
 * edits an applied migration. A pull request left unlabeled is reported through `warn` before the
 * labeling error is rethrown, because the dispatcher would otherwise never see it.
 */
export const openAgentPr = (
  client: Pick<
    GitHubRestClient,
    "findOpenPull" | "createPull" | "addLabels" | "removeLabel" | "getPull"
  >,
  pull: { title: string; head: string; base: string; body: string },
  changedFiles: readonly ChangedFile[],
  warn: (line: string) => void,
): OpenPrOutcome => {
  if (extractLinkedIssueNumbers(pull.body).length === 0) {
    throw new Error("The pull request body must link its issue with `Closes #<issue-number>`.");
  }
  const migrationEdits = findAppliedMigrationEdits(changedFiles);
  if (migrationEdits.length > 0) {
    throw new Error(`Refusing to open a pull request.\n${migrationEdits.join("\n")}`);
  }
  const reviewLabel = reviewLabelFor(changedFiles.map((file) => file.path));
  const existingPr = client.findOpenPull(pull);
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
  const otherLabel = reviewLabel === AGENT_LABELS.skim ? AGENT_LABELS.read : AGENT_LABELS.skim;
  if (existingPr && client.getPull(pr.number).labels.includes(otherLabel)) {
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

const escalate = (client: GitHubRestClient, number: number, reason: string) => {
  client.addLabels(number, [AGENT_LABELS.needsHuman]);
  client.postIssueComment(number, `Escalating to human: ${reason}`);
};

const readIssue = (client: GitHubRestClient, issueNumber: number) => {
  const issue = client.getIssue(issueNumber);
  return {
    number: issue.number,
    state: issue.state.toUpperCase(),
    title: issue.title,
    body: issue.body,
    labels: issue.labels,
    comments: issue.commentCount > 0 ? client.listIssueComments(issueNumber) : [],
  };
};

type QueueCommandOptions = {
  issue: { issueNumber: number };
  ready: Record<never, never>;
  take: { issueNumbers: number[] };
  sweep: { apply: boolean };
  stale: Record<never, never>;
  "open-pr": { title: string; head: string; base: string; bodyFile?: string; body: string };
  escalate: { targetNumber: number; reason: string };
};

export type QueueCommandName = keyof QueueCommandOptions;

type QueueCommandOf<C extends QueueCommandName> = { command: C } & QueueCommandOptions[C];

export type QueueCommand = { [C in QueueCommandName]: QueueCommandOf<C> }[QueueCommandName];

const ISSUE_USAGE = "Usage: queue.ts issue <issue-number>";
const READY_USAGE = "Usage: queue.ts ready";
const TAKE_USAGE = "Usage: queue.ts take <issue-number> [<issue-number>...]";
const SWEEP_USAGE = "Usage: queue.ts sweep [--apply]";
const STALE_USAGE = "Usage: queue.ts stale";
const OPEN_PR_USAGE =
  "Usage: queue.ts open-pr --title <title> --head <branch> [--base main] (--body-file <path> | --body <text>)";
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
    },
    usage: OPEN_PR_USAGE,
  });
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
        issueNumber: readNumberPositional(positionals, "issue-number", ISSUE_USAGE),
      };
    }
    case "ready":
      parseCliArgs(rest, { options: {}, usage: READY_USAGE });
      return { command };
    case "take":
      return parseTakeArgs(rest);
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
    case "open-pr":
      return parseOpenPrArgs(rest);
    case "escalate":
      return parseEscalateArgs(rest);
    default:
      throw new Error(
        `Unknown queue command "${command ?? ""}". Expected "issue", "ready", "take", "sweep", "stale", "open-pr", or "escalate".`,
      );
  }
};

/** The GitHub operations and side effects a queue command may use. */
export type QueueDeps = {
  client: GitHubRestClient;
  now: () => number;
  readFile: (path: string) => string;
  /** Lists what the checked-out branch changes relative to `origin/<base>`. */
  changedFiles: (base: string) => ChangedFile[];
  /** Writes a diagnostic line to standard error. */
  warn: (line: string) => void;
};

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
  sweep: {
    pretty: true,
    run: ({ apply }, { client, now }) => sweepDispatches(client, { apply, nowMs: now() }),
  },
  stale: {
    pretty: true,
    run: (_command, { client, now }) => ({ prs: findStalePrs(client, now()) }),
  },
  "open-pr": {
    run: ({ title, head, base, bodyFile, body }, { client, readFile, changedFiles, warn }) =>
      openAgentPr(
        client,
        { title, head, base, body: bodyFile ? readFile(bodyFile) : body },
        changedFiles(base),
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
    changedFiles: (base) => readChangedFiles(REPO_ROOT, `origin/${base}...HEAD`),
    warn: console.error,
  });
  console.log(output);
};

if (import.meta.main) {
  runCli();
}
