import { z } from "zod";

import {
  AGENT_LABELS,
  isAgentAuthored,
  TRUSTED_AUTHOR_ASSOCIATIONS,
  withAgentFooter,
} from "../../verification/agent-policy.ts";
import type {
  IssueComment,
  PullFileChange,
  RestPullReview,
  RestPullReviewComment,
} from "../github.ts";
import { MS_PER_DAY } from "../scout/runs.ts";
import { compactReason } from "../scout/tracked-issues.ts";

/** The title of the one issue the check rewrites for the maintainer. */
export const DESK_TITLE = "Agent desk";

/** How many days the pilot runs before the maintainer judges its measures. */
const PILOT_DAYS = 7;

/** How long a rejected issue stays on the desk. */
const RECENT_REJECTION_DAYS = 14;

/** What the maintainer is told once, when the desk is created, because REST cannot pin an issue. */
export const PIN_NOTE = "pin this issue once in the GitHub UI";

/** Merged `agent:skim` pull requests the auto-merge gate needs before it can pass or fail. */
const GATE_MIN_SKIM_PRS = 10;

const DESK_MARKER_PATTERN = /<!--\s*merit-desk:\s*(\{[\s\S]*?\})\s*-->/;

const deskMarkerSchema = z.object({ pilotStartedAt: z.string().min(10) });

/** The marker that keeps the pilot's start across rewrites of the desk body. */
export const formatDeskMarker = (pilotStartedAt: string): string =>
  `<!-- merit-desk: ${JSON.stringify({ pilotStartedAt })} -->`;

/**
 * When the pilot started: the time in the desk body's marker, kept verbatim, else `fallback`, the
 * issue's creation time, for a missing or corrupt marker.
 */
export const readPilotStartedAt = (body: string, fallback: string): string => {
  const raw = DESK_MARKER_PATTERN.exec(body)?.[1];
  if (raw) {
    try {
      const parsed = deskMarkerSchema.safeParse(JSON.parse(raw));
      if (parsed.success && !Number.isNaN(Date.parse(parsed.data.pilotStartedAt))) {
        return parsed.data.pilotStartedAt;
      }
    } catch {
      // A corrupt marker reads as a missing one.
    }
  }
  return fallback;
};

/** One line of a section: an issue or pull request, or the error that kept it from being read. */
export type DeskItem = {
  number: number;
  title: string;
  /** Why it is listed, such as the escalation reason or the recorded rejection reason. */
  detail?: string;
  /** Why its data could not be read; the line then shows this instead of the title. */
  error?: string;
};

/** Lines a pull request adds and removes, split into production and test code. */
export type PullLines = { productionAdded: number; productionRemoved: number; testAdded: number };

const TEST_PATH_PATTERN =
  /\.(?:test|spec|stories|fixtures)\.|\/(?:tests|e2e|testing)\/|\.integration\.ts$/;

/** Splits changed files into production and test lines; markdown and verification records count as neither. */
export const countPullLines = (changes: readonly PullFileChange[]): PullLines => {
  const lines: PullLines = { productionAdded: 0, productionRemoved: 0, testAdded: 0 };
  for (const { path, additions, deletions } of changes) {
    if (
      /\.mdx?$/.test(path) ||
      path.startsWith("verifications/") ||
      path.includes("/verifications/")
    ) {
      continue;
    }
    if (TEST_PATH_PATTERN.test(`/${path}`)) {
      lines.testAdded += additions;
    } else {
      lines.productionAdded += additions;
      lines.productionRemoved += deletions;
    }
  }
  return lines;
};

/** A pull request an agent opened since the pilot started, with what the measures need of it. */
export type PilotPr = {
  number: number;
  title: string;
  state: "open" | "merged" | "closed";
  /** `skim` and `read` by their labels; a pull request with neither is `other`. */
  kind: "skim" | "read" | "other";
  badMerge: boolean;
  /** Maintainer touches of a merged pull request; null when not counted or not readable. */
  touches: number | null;
  /** Lines of a merged pull request; absent when not counted or not readable. */
  lines?: PullLines;
  /** Why its touches could not be read. */
  error?: string;
};

export type MeasureResult = "pass" | "fail" | "not enough data" | "tracked";

export type DeskMeasure = {
  id:
    | "yield"
    | "touches-skim"
    | "touches-read"
    | "substance"
    | "bad-merges"
    | "auto-merge-gate"
    | "net-production"
    | "test-ratio"
    | "skipped-findings";
  name: string;
  value: string;
  threshold: string;
  result: MeasureResult;
};

export type DeskInput = {
  pilotStartedAt: string;
  nowMs: number;
  needsAnswer: readonly DeskItem[];
  readySkim: readonly DeskItem[];
  readyRead: readonly DeskItem[];
  rejected: readonly DeskItem[];
  pilotPrs: readonly PilotPr[];
  /** Skipped-finding lines the scout recorded in state comments since the pilot started. */
  skippedFindings: number;
  /** Whether the desk issue carries `agent:auto-merge`, the maintainer's opt-in. */
  autoMergeSwitch: boolean;
};

export type Desk = {
  pilotStartedAt: string;
  needsAnswer: readonly DeskItem[];
  readyToMerge: { skim: readonly DeskItem[]; read: readonly DeskItem[] };
  recentlyRejected: readonly DeskItem[];
  measures: DeskMeasure[];
  /** Pilot pull requests whose touches could not be read; the measures leave them out. */
  unreadablePrs: DeskItem[];
  gatePassed: boolean;
  /** Whether the desk issue carries `agent:auto-merge`. */
  autoMergeSwitch: boolean;
  body: string;
};

/** How the maintainer reviews a pull request, by its label; one with neither label is `other`. */
export const reviewKindOf = (labels: readonly string[]): PilotPr["kind"] => {
  if (labels.includes(AGENT_LABELS.read)) {
    return "read";
  }
  return labels.includes(AGENT_LABELS.skim) ? "skim" : "other";
};

type TouchSources = {
  comments: readonly IssueComment[];
  reviews: readonly RestPullReview[];
  reviewComments: readonly RestPullReviewComment[];
  /** Comments on the issue the pull request closes; null when it closes none. */
  issueComments: readonly IssueComment[] | null;
  pullCreatedAtMs: number;
};

/** Text a maintainer wrote: a trusted author, not a bot, and not an agent under the shared login. */
export const isMaintainerText = (comment: {
  body: string | null | undefined;
  authorAssociation: string;
  isBot: boolean;
}): boolean =>
  TRUSTED_AUTHOR_ASSOCIATIONS.has(comment.authorAssociation) &&
  !comment.isBot &&
  !isAgentAuthored(comment.body);

/**
 * How often the maintainer had to touch a pull request: their issue comments, reviews with a body
 * or a verdict other than `COMMENTED`, and review comments on it, plus their comments on the issue
 * it closes made after the pull request was created. Agents act under the maintainer's login, so
 * the agent footer, not the author, tells their text from the maintainer's.
 */
export const countMaintainerTouches = ({
  comments,
  reviews,
  reviewComments,
  issueComments,
  pullCreatedAtMs,
}: TouchSources): number =>
  comments.filter(isMaintainerText).length +
  reviews.filter(
    (review) =>
      review.submittedAt !== null &&
      isMaintainerText(review) &&
      (review.body.trim() !== "" || review.state.toUpperCase() !== "COMMENTED"),
  ).length +
  reviewComments.filter((comment) =>
    isMaintainerText({
      body: comment.body,
      authorAssociation: comment.author_association,
      isBot: comment.isBot,
    }),
  ).length +
  (issueComments ?? []).filter(
    (comment) => Date.parse(comment.createdAt) > pullCreatedAtMs && isMaintainerText(comment),
  ).length;

const percent = (part: number, whole: number): string => `${Math.round((part / whole) * 100)}%`;

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

const roundedMean = (values: readonly number[]): string => String(Number(mean(values).toFixed(2)));

const resultOf = (passed: boolean): MeasureResult => (passed ? "pass" : "fail");

const touchMeasure = (
  merged: readonly PilotPr[],
  {
    id,
    name,
    kind,
    limit,
  }: { id: DeskMeasure["id"]; name: string; kind: PilotPr["kind"]; limit: number },
): DeskMeasure => {
  const touches = merged
    .filter((pr) => pr.kind === kind && pr.touches !== null)
    .map((pr) => pr.touches ?? 0);
  return touches.length === 0
    ? {
        id,
        name,
        value: `no merged agent:${kind} PRs yet`,
        threshold: `≤ ${limit}`,
        result: "not enough data",
      }
    : {
        id,
        name,
        value: `${roundedMean(touches)} (${touches.length} merged)`,
        threshold: `≤ ${limit}`,
        result: resultOf(mean(touches) <= limit),
      };
};

const yieldMeasure = (prs: readonly PilotPr[]): DeskMeasure => {
  const open = prs.filter((pr) => pr.state === "open").length;
  const merged = prs.filter((pr) => pr.state === "merged").length;
  const closed = merged + prs.filter((pr) => pr.state === "closed").length;
  return closed === 0
    ? {
        id: "yield",
        name: "Yield",
        value: `no closed agent PRs yet (${open} open)`,
        threshold: "≥ 60%",
        result: "not enough data",
      }
    : {
        id: "yield",
        name: "Yield",
        value: `${percent(merged, closed)} (${merged} merged of ${closed} closed; ${open} open)`,
        threshold: "≥ 60%",
        result: resultOf(merged * 5 >= closed * 3),
      };
};

const substanceMeasure = (prs: readonly PilotPr[]): DeskMeasure => {
  const reads = prs.filter((pr) => pr.kind === "read").length;
  return prs.length === 0
    ? {
        id: "substance",
        name: "Substance",
        value: "no agent PRs yet",
        threshold: "≥ 1 in 3",
        result: "not enough data",
      }
    : {
        id: "substance",
        name: "Substance",
        value: `${percent(reads, prs.length)} (${reads} agent:read of ${prs.length} opened)`,
        threshold: "≥ 1 in 3",
        result: resultOf(reads * 3 >= prs.length),
      };
};

const badMergeMeasure = (merged: readonly PilotPr[]): DeskMeasure => {
  const bad = merged.filter((pr) => pr.badMerge).length;
  return {
    id: "bad-merges",
    name: "Bad merges",
    value: merged.length === 0 ? "no merged agent PRs yet" : `${bad} of ${merged.length} merged`,
    threshold: "0",
    result: bad > 0 ? "fail" : merged.length === 0 ? "not enough data" : "pass",
  };
};

const gateMeasure = (merged: readonly PilotPr[]): DeskMeasure => {
  const measured = merged.filter((pr) => pr.kind === "skim" && pr.touches !== null);
  const untouched = measured.filter((pr) => pr.touches === 0).length;
  const enough = measured.length >= GATE_MIN_SKIM_PRS;
  const blockers = [
    ...(merged.some((pr) => pr.badMerge) ? ["a merged agent PR was a bad merge"] : []),
    ...(merged.some((pr) => pr.kind === "skim" && pr.error !== undefined)
      ? ["a merged agent:skim PR could not be read"]
      : []),
  ];
  const ratio =
    measured.length === 0
      ? "no merged agent:skim PRs yet"
      : `${percent(untouched, measured.length)} (${untouched} of ${measured.length} merged agent:skim, untouched)`;
  return {
    id: "auto-merge-gate",
    name: "Auto-merge gate",
    value: enough && blockers.length > 0 ? `${ratio}; blocked: ${blockers.join(", ")}` : ratio,
    threshold: `≥ 90% over ≥ ${GATE_MIN_SKIM_PRS} PRs`,
    result: !enough
      ? "not enough data"
      : resultOf(untouched * 10 >= measured.length * 9 && blockers.length === 0),
  };
};

const tracked = (id: DeskMeasure["id"], name: string, value: string): DeskMeasure => ({
  id,
  name,
  value,
  threshold: "none",
  result: "tracked",
});

/** How much code merged agent PRs keep: net production lines, test-to-production ratio, skipped findings. */
const codeKeptMeasures = (merged: readonly PilotPr[], skippedFindings: number): DeskMeasure[] => {
  const counted = merged.flatMap((pr) => (pr.lines ? [pr.lines] : []));
  const productionAdded = counted.reduce((sum, lines) => sum + lines.productionAdded, 0);
  const testAdded = counted.reduce((sum, lines) => sum + lines.testAdded, 0);
  const none = "no merged agent PRs yet";
  return [
    tracked(
      "net-production",
      "Net production lines per merged PR",
      counted.length === 0
        ? none
        : `${roundedMean(counted.map((lines) => lines.productionAdded - lines.productionRemoved))} (${counted.length} merged)`,
    ),
    tracked(
      "test-ratio",
      "Test lines added per production line added",
      counted.length === 0
        ? none
        : productionAdded === 0
          ? `${testAdded} test lines, no production lines added`
          : `${Number((testAdded / productionAdded).toFixed(2))} (${testAdded} ÷ ${productionAdded})`,
    ),
    tracked("skipped-findings", "Skipped findings (minor, not filed)", String(skippedFindings)),
  ];
};

/** The pilot's measures, each with its value, threshold, and whether it passes. */
export const computeMeasures = (prs: readonly PilotPr[], skippedFindings = 0): DeskMeasure[] => {
  const merged = prs.filter((pr) => pr.state === "merged");
  return [
    yieldMeasure(prs),
    touchMeasure(merged, {
      id: "touches-skim",
      name: "Maintainer touches, skim",
      kind: "skim",
      limit: 0.5,
    }),
    touchMeasure(merged, {
      id: "touches-read",
      name: "Maintainer touches, read",
      kind: "read",
      limit: 2,
    }),
    substanceMeasure(prs),
    badMergeMeasure(merged),
    gateMeasure(merged),
    ...codeKeptMeasures(merged, skippedFindings),
  ];
};

const NOTHING = "Nothing.";

const renderItem = (item: DeskItem): string =>
  item.error === undefined
    ? `- #${item.number} ${item.title}${item.detail ? ` (${item.detail})` : ""}`
    : `- #${item.number} (could not read: ${compactReason(item.error)})`;

const renderItems = (items: readonly DeskItem[]): string =>
  items.length === 0 ? NOTHING : items.map(renderItem).join("\n");

const renderMeasures = (measures: readonly DeskMeasure[]): string =>
  [
    "| Measure | Value | Threshold | Result |",
    "| --- | --- | --- | --- |",
    ...measures.map(
      (measure) =>
        `| ${measure.name} | ${measure.value} | ${measure.threshold} | ${measure.result} |`,
    ),
  ].join("\n");

/** The day of the pilot, counting the day it started as day 1. */
export const pilotDay = (pilotStartedAt: string, nowMs: number): number =>
  Math.max(1, Math.floor((nowMs - Date.parse(pilotStartedAt)) / MS_PER_DAY) + 1);

export const GATE_PASSED_NOTE = `Tier 1 auto-merge gate passed: add the \`${AGENT_LABELS.autoMerge}\` label to this issue to turn auto-merge on.`;

/** The one line under the measures table that says whether auto-merge is on. */
const autoMergeState = (switchOn: boolean, gatePassed: boolean): string => {
  if (!switchOn) {
    return gatePassed
      ? GATE_PASSED_NOTE
      : `Auto-merge is off. Add the \`${AGENT_LABELS.autoMerge}\` label to this issue to turn it on; it acts only once the Tier 1 gate passes.`;
  }
  return gatePassed
    ? `Auto-merge is on: eligible \`${AGENT_LABELS.skim}\` pull requests merge by themselves. Remove the \`${AGENT_LABELS.autoMerge}\` label to stop.`
    : `Auto-merge is on (\`${AGENT_LABELS.autoMerge}\`) but the Tier 1 gate has not passed, so nothing merges by itself.`;
};

/** Builds the desk from what the loader read: its sections, the measures, and the rendered body. */
export const buildDesk = (input: DeskInput): Desk => {
  const measures = computeMeasures(input.pilotPrs, input.skippedFindings);
  const gatePassed = measures.some(
    (measure) => measure.id === "auto-merge-gate" && measure.result === "pass",
  );
  const unreadablePrs = input.pilotPrs
    .filter((pr) => pr.error !== undefined)
    .map(({ number, title, error }) => ({ number, title, error: error ?? "" }));
  const body = withAgentFooter(
    [
      formatDeskMarker(input.pilotStartedAt),
      `# ${DESK_TITLE}`,
      `## Needs your answer\n\n${renderItems(input.needsAnswer)}`,
      `## Ready to merge\n\n**Skim**\n\n${renderItems(input.readySkim)}\n\n**Read**\n\n${renderItems(input.readyRead)}`,
      `## Recently rejected\n\n${renderItems(input.rejected)}`,
      [
        `## Pilot measures`,
        renderMeasures(measures),
        autoMergeState(input.autoMergeSwitch, gatePassed),
        ...(unreadablePrs.length > 0 ? [unreadablePrs.map(renderItem).join("\n")] : []),
        `Pilot started ${input.pilotStartedAt.slice(0, 10)}; day ${pilotDay(input.pilotStartedAt, input.nowMs)} of ${PILOT_DAYS}.`,
      ].join("\n\n"),
    ].join("\n\n"),
  );
  return {
    pilotStartedAt: input.pilotStartedAt,
    needsAnswer: input.needsAnswer,
    readyToMerge: { skim: input.readySkim, read: input.readyRead },
    recentlyRejected: input.rejected,
    measures,
    unreadablePrs,
    gatePassed,
    autoMergeSwitch: input.autoMergeSwitch,
    body,
  };
};

/** Whether two bodies differ in more than the line endings GitHub may normalize. */
export const deskBodyChanged = (current: string, rendered: string): boolean =>
  current.replaceAll("\r\n", "\n").trim() !== rendered.trim();

export const RECENT_REJECTION_MS = RECENT_REJECTION_DAYS * MS_PER_DAY;
