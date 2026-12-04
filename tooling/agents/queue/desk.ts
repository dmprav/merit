import { z } from "zod";

import {
  AGENT_LABELS,
  TRUSTED_AUTHOR_ASSOCIATIONS,
  isAgentAuthored,
  withAgentFooter,
} from "../../verification/agent-policy.ts";
import type {
  PullFileChange,
  IssueComment,
  RestPullReview,
  RestPullReviewComment,
} from "../github.ts";
import { MS_PER_DAY } from "../scout/runs.ts";
import { compactReason } from "../scout/tracked-issues.ts";
import { type DeskMeasure, computeMeasures } from "./desk-measures.ts";

export { type DeskMeasure, computeMeasures } from "./desk-measures.ts";

/** The title of the one issue the check rewrites for the maintainer. */
export const DESK_TITLE = "Agent desk";

/** How many days the pilot runs before the maintainer judges its measures. */
const PILOT_DAYS = 7;

/** How long a rejected issue stays on the desk. */
const RECENT_REJECTION_DAYS = 14;

/** What the maintainer is told once, when the desk is created, because REST cannot pin an issue. */
export const PIN_NOTE = "pin this issue once in the GitHub UI";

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
const isMaintainerText = (comment: {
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
