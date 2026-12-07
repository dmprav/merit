import { readFileSync } from "node:fs";

import { parseCliArgs } from "../cli.ts";
import { runGit } from "../git.ts";
import { REPO_ROOT } from "../paths.ts";
import {
  AGENT_LABELS,
  parseProposalMarker,
  extractLinkedIssueNumbers,
} from "../verification/agent-policy.ts";
import { type GitHubIssueClient, createGitHubIssueClient, resolveRepoIdentity } from "./github.ts";
import type { RepoIdentity } from "./github/transport.ts";
import { type ExistingIssueSummary, findDuplicateProposal } from "./proposal/duplicates.ts";
import {
  type ProposalInput,
  type ProposalEvidence,
  targetLabelFor,
  type ProposalKind,
  type ProposalTier,
  classifyProposalTier,
  proposalInputSchema,
} from "./proposal/input.ts";
import { renderProposalMarkdown } from "./proposal/markdown.ts";

export {
  MAX_READY_DEPTH,
  type ProposalEvidence,
  IMPACT_CLASSES,
  proposalInputSchema,
  type ProposalInput,
  type ProposalKind,
  type ProposalTier,
  type ProposalTierClassification,
  isTier1DocPath,
  targetLabelFor,
  classifyProposalTier,
} from "./proposal/input.ts";
export {
  type ExistingIssueSummary,
  type DuplicateCheckResult,
  findDuplicateProposal,
} from "./proposal/duplicates.ts";
export { renderProposalMarkdown } from "./proposal/markdown.ts";

const listExistingIssues = (
  client: Pick<GitHubIssueClient, "listIssues">,
): ExistingIssueSummary[] => {
  const byNumber = new Map<number, ExistingIssueSummary>();
  for (const issue of [
    ...client.listIssues({ state: "open" }),
    ...client.listIssues({ state: "closed", label: AGENT_LABELS.wontfix }),
    ...client.listIssues({ state: "closed", label: AGENT_LABELS.duplicate }),
  ]) {
    byNumber.set(issue.number, issue);
  }
  return [...byNumber.values()];
};

/** Steps from a scout finding that a marker records, or 0 for an issue no scout or work session filed. */
const markerDepth = (body: string): number => parseProposalMarker(body)?.depth ?? 0;

export type ProposalParent = {
  depth: number;
  /** The issue a follow-up continues: its parent issue, or the first issue its parent pull request closes. */
  issue?: number;
};

/**
 * Computes a proposal's depth: 0 for a scout finding, else one more than its parent issue's, or than
 * the lowest-numbered issue a parent pull request links with any keyword the queue gate accepts, as the queue reads
 * it (depth 1 when it links none). Reads the parent, so a parent that does not exist refuses the proposal.
 */
export const resolveProposalParent = (
  client: Pick<GitHubIssueClient, "viewIssue">,
  { parent }: Pick<ProposalInput, "parent">,
): ProposalParent => {
  if (!parent) {
    return { depth: 0 };
  }
  const { body } = client.viewIssue(parent.number);
  if (parent.type === "issue") {
    return { depth: markerDepth(body) + 1, issue: parent.number };
  }
  const closedIssue = extractLinkedIssueNumbers(body)[0];
  return closedIssue === undefined
    ? { depth: 1 }
    : { depth: markerDepth(client.viewIssue(closedIssue).body) + 1, issue: closedIssue };
};

/**
 * Refuses evidence whose commit is not on `origin/<branch>`, fetching the branch first, so a builder
 * can always pick up the test the scout proved the finding with.
 */
export const verifyEvidenceBranch = (
  repoRoot: string,
  { branch, commit }: Pick<ProposalEvidence, "branch" | "commit">,
): void => {
  if (!branch || !commit) {
    return;
  }

  try {
    runGit(repoRoot, ["fetch", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
    runGit(repoRoot, ["merge-base", "--is-ancestor", commit, `origin/${branch}`]);
  } catch (error) {
    throw new Error(
      `Evidence commit ${commit} is not reachable from origin/${branch}. Push the evidence branch, then file again.`,
      { cause: error },
    );
  }
};

export type ProposalCliOptions = { file?: string; dryRun: boolean };

/** Rejects unknown flags before any GitHub call, so a misspelt `--dry-run` never files an issue. */
export const parseProposalArgs = (args: readonly string[]): ProposalCliOptions => {
  const { values } = parseCliArgs(args, {
    options: {
      file: { type: "string" },
      "dry-run": { type: "boolean" },
    },
    usage: "Usage: proposal.ts [--file <proposal.json>] [--dry-run] (reads stdin without --file)",
  });
  // Only an absent --file reads stdin; an empty one would silently read a different proposal.
  if (values.file === "") {
    throw new Error("--file requires a value.");
  }
  return {
    ...(values.file !== undefined ? { file: values.file } : {}),
    dryRun: values["dry-run"] ?? false,
  };
};

/** Labels a filed proposal: ready or proposed, then design, maintenance, and the scout's extras. */
export const selectProposalLabels = (
  proposal: Pick<ProposalInput, "kind" | "ambiguous" | "extraLabels">,
  depth: number,
): string[] => [
  ...new Set([
    targetLabelFor(proposal, depth),
    ...(proposal.kind === "design" ? [AGENT_LABELS.design] : []),
    AGENT_LABELS.maintenance,
    ...proposal.extraLabels,
  ]),
];

export type ProposalOutcome =
  | {
      status: "dry_run";
      kind: ProposalKind;
      depth: number;
      tier: ProposalTier;
      targetLabel: string;
      labels: string[];
      reasons: string[];
      markdown: string;
    }
  | { status: "duplicate"; matchedIssue: number; reason: string }
  | {
      status: "created";
      url: string;
      kind: ProposalKind;
      depth: number;
      tier: ProposalTier;
      targetLabel: string;
      labels: string[];
    };

/**
 * Checks a proposal's evidence branch, classifies and renders it, then files it as an issue unless
 * this is a dry run or an existing issue already covers it. Throws, filing nothing, when the
 * evidence commit is not on its branch or the parent cannot be read.
 */
export const fileProposal = (
  client: Pick<GitHubIssueClient, "listIssues" | "createIssue" | "viewIssue">,
  proposal: ProposalInput,
  {
    dryRun,
    verifyEvidence,
    repo,
  }: { dryRun: boolean; verifyEvidence: (evidence: ProposalEvidence) => void; repo?: RepoIdentity },
): ProposalOutcome => {
  proposal.evidence.forEach(verifyEvidence);
  const { depth, issue: parentIssue } = resolveProposalParent(client, proposal);
  const classification = classifyProposalTier({
    paths: proposal.paths,
    ambiguous: proposal.ambiguous,
    kind: proposal.kind,
  });
  const { tier, reasons } = classification;
  const targetLabel = targetLabelFor(proposal, depth);
  const markdown = renderProposalMarkdown(proposal, classification, depth, repo);
  const labels = selectProposalLabels(proposal, depth);

  if (dryRun) {
    return {
      status: "dry_run",
      kind: proposal.kind,
      depth,
      tier,
      targetLabel,
      labels,
      reasons,
      markdown,
    };
  }

  const dup = findDuplicateProposal(proposal, listExistingIssues(client), parentIssue);
  if (dup.duplicate) {
    return { status: "duplicate", matchedIssue: dup.matchedIssue.number, reason: dup.reason };
  }

  const url = client.createIssue({ title: proposal.title, body: markdown, labels });
  return { status: "created", url, kind: proposal.kind, depth, tier, targetLabel, labels };
};

const runCli = () => {
  const { file: filePath, dryRun } = parseProposalArgs(process.argv.slice(2));

  const rawInput = filePath ? readFileSync(filePath, "utf8") : readFileSync(0, "utf8");
  const proposal = proposalInputSchema.parse(JSON.parse(rawInput));

  let repo: RepoIdentity | undefined;
  try {
    repo = resolveRepoIdentity(REPO_ROOT);
  } catch (error) {
    if (!dryRun) {
      throw error;
    }
  }
  const client = createGitHubIssueClient({ repoRoot: REPO_ROOT, repo });
  const outcome = fileProposal(client, proposal, {
    dryRun,
    repo,
    verifyEvidence: (evidence) => verifyEvidenceBranch(REPO_ROOT, evidence),
  });
  console.log(
    outcome.status === "dry_run" ? JSON.stringify(outcome, null, 2) : JSON.stringify(outcome),
  );
};

if (import.meta.main) {
  runCli();
}
