import { normalizeRepoPath } from "../../cli.ts";
import { AGENT_LABELS, parseProposalMarker } from "../../verification/agent-policy.ts";
import type { ProposalInput } from "./input.ts";

export type ExistingIssueSummary = {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
  labels: string[];
  body?: string;
};

export type DuplicateCheckResult =
  | { duplicate: true; matchedIssue: ExistingIssueSummary; reason: string }
  | { duplicate: false };

const tokenize = (value: string): Set<string> =>
  new Set(
    value
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((token) => token.length >= 3),
  );

const jaccard = (left: Set<string>, right: Set<string>): number => {
  if (left.size === 0 || right.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) {
      intersection += 1;
    }
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
};

/** Title token similarity at which two proposals touching the same files are duplicates. */
const DUPLICATE_TITLE_SIMILARITY = 0.6;
/** Title token similarity at which heavily overlapping file sets mark a duplicate. */
const RELATED_TITLE_SIMILARITY = 0.25;
/** Share of the smaller file set that two proposals must have in common to overlap heavily. */
const DUPLICATE_PATH_OVERLAP = 0.7;

type ProposalFingerprint = {
  normalizedTitle: string;
  titleTokens: Set<string>;
  paths: Set<string>;
};

/** Open issues, and closed issues rejected as won't-fix or duplicate, block a matching proposal. */
const blocksMatchingProposals = (issue: ExistingIssueSummary) =>
  issue.state === "OPEN" ||
  issue.labels.some((label) => label === AGENT_LABELS.wontfix || label === AGENT_LABELS.duplicate);

/** Explains why `issue` duplicates the proposal, or returns null when it does not. */
const duplicateReason = (
  proposal: ProposalFingerprint,
  issue: ExistingIssueSummary,
): string | null => {
  if (issue.title.trim().toLowerCase() === proposal.normalizedTitle) {
    return `matches existing ${issue.state.toLowerCase()} issue #${issue.number} title`;
  }

  const similarity = jaccard(proposal.titleTokens, tokenize(issue.title));
  const markerMeta = issue.body ? parseProposalMarker(issue.body) : null;
  const existingPaths = (markerMeta?.paths ?? []).map(normalizeRepoPath);
  const sharedPathCount = existingPaths.filter((filePath) => proposal.paths.has(filePath)).length;
  const pathsCompatible = sharedPathCount > 0 || existingPaths.length === 0;
  if (similarity >= DUPLICATE_TITLE_SIMILARITY && pathsCompatible) {
    return `high title similarity (${similarity.toFixed(2)}) with #${issue.number}`;
  }

  const minPathCount = Math.min(proposal.paths.size, existingPaths.length);
  const pathOverlap = minPathCount > 0 ? sharedPathCount / minPathCount : 0;
  if (pathOverlap >= DUPLICATE_PATH_OVERLAP && similarity >= RELATED_TITLE_SIMILARITY) {
    return `high path overlap (${Math.round(pathOverlap * 100)}%) and related title (${similarity.toFixed(2)}) with #${issue.number}`;
  }
  return null;
};

/** A follow-up is work its parent issue left out, so the still-open `parentIssue` never duplicates it. */
export const findDuplicateProposal = (
  proposal: Pick<ProposalInput, "title" | "paths">,
  existingIssues: readonly ExistingIssueSummary[],
  parentIssue?: number,
): DuplicateCheckResult => {
  const fingerprint: ProposalFingerprint = {
    normalizedTitle: proposal.title.trim().toLowerCase(),
    titleTokens: tokenize(proposal.title),
    paths: new Set(proposal.paths.map(normalizeRepoPath)),
  };
  for (const issue of existingIssues.filter(
    (candidate) => candidate.number !== parentIssue && blocksMatchingProposals(candidate),
  )) {
    const reason = duplicateReason(fingerprint, issue);
    if (reason !== null) {
      return { duplicate: true, matchedIssue: issue, reason };
    }
  }
  return { duplicate: false };
};
