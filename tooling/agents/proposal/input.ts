import { z } from "zod";

import { normalizeRepoPath } from "../../cli.ts";
import { AGENT_LABELS, findProtectedPaths } from "../../verification/agent-policy.ts";
import {
  type MechanismClassification,
  classifyChangedPaths,
} from "../../verification/architecture/mechanisms.ts";
import { areaForPath } from "../scout/runs.ts";
import { hasRunIdForm } from "../scout/state-marker.ts";

/** A pull request proposal at most this many steps from a scout finding is ready for a work session. */
export const MAX_READY_DEPTH = 2;

const EVIDENCE_OUTPUT_MAX_LENGTH = 1500;

const TEST_FILE_PATTERN = /\.(?:test|spec|integration)\.tsx?$/;
const TIER1_DOC_PATTERN =
  /^(?:docs\/.+\.(?:md|mdx)$|(?:capabilities|foundation|interfaces|app|tooling)\/.+\/README\.md$)/;
const GLOB_CHAR_PATTERN = /[*?{}[\]]/;

const singleLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !value.includes("\n"), "must be a single line");

const nonAgentLabelSchema = singleLine(40)
  .refine(
    (label) => !/[,`"']/.test(label),
    "extraLabels must be a single label without commas or quotes",
  )
  .refine(
    (label) => !label.toLowerCase().startsWith("agent:"),
    "extraLabels cannot contain workflow-controlled agent:* labels",
  );

const evidenceSchema = z
  .object({
    type: z.enum(["failing-test", "surviving-mutation", "command"]),
    /** What was run, so a builder can run it again. */
    command: singleLine(300),
    /** The relevant excerpt of what the command printed. */
    output: z.string().trim().min(1).max(EVIDENCE_OUTPUT_MAX_LENGTH),
    citations: z
      .array(singleLine(200).regex(/^[^\s:]+:\d+(?:-\d+)?$/, "must be file:line"))
      .min(1)
      .max(8),
    branch: z
      .string()
      .max(200)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, "must be a plain branch name")
      .refine((branch) => !branch.includes(".."), "must be a plain branch name")
      .optional(),
    commit: z
      .string()
      .regex(/^[0-9a-f]{7,40}$/, "must be a lowercase commit hash")
      .optional(),
  })
  .superRefine((evidence, context) => {
    if (evidence.type === "failing-test" && (!evidence.branch || !evidence.commit)) {
      context.addIssue({
        code: "custom",
        message: "a failing-test needs the evidence branch and the commit holding the test",
      });
    }
  });

export type ProposalEvidence = z.output<typeof evidenceSchema>;

/** One evidence entry, or several when a run bundles findings from one area into one issue. */
const evidenceListSchema = z.preprocess(
  (raw: unknown) => (Array.isArray(raw) ? (raw as unknown[]) : [raw]),
  z.tuple([evidenceSchema], evidenceSchema),
);

/**
 * `code-reduction` removes more code than it adds (tests count) and never adds production lines.
 * `guardrail` adds or tightens an architecture, type, lint, CI, or test check that prevents a
 * recurring defect class and may include the minimal cleanup required for the new check to pass.
 */
export const IMPACT_CLASSES = [
  "core-workflow",
  "data-integrity",
  "security",
  "code-reduction",
  "guardrail",
  "minor",
] as const;

const impactSchema = z.object({
  /** Who hits the problem or gains from the change. */
  who: singleLine(160),
  /** How often they hit it. */
  frequency: singleLine(160),
  /** What it costs them, or what the change saves in code to maintain. */
  consequence: singleLine(200),
});

const parentSchema = z.object({
  type: z.enum(["issue", "pr"]),
  number: z.number().int().positive(),
});

const baseProposalFields = {
  /** The scout run that found it (depth 0); a follow-up names `parent` instead. */
  run: z
    .string()
    .refine(hasRunIdForm, "must be a run id such as change-batch or area:<area>")
    .optional(),
  parent: parentSchema.optional(),
  title: singleLine(100),
  why: singleLine(220),
  impact: impactSchema,
  impactClass: z
    .enum(IMPACT_CLASSES)
    .refine(
      (impactClass) => impactClass !== "minor",
      "a minor finding is never filed: record it with `scout.ts advance --skipped` (scout run) or drop it (follow-up)",
    ),
  evidence: evidenceListSchema,
  change: z.array(singleLine(140)).min(1).max(5),
  decision: singleLine(200),
  whyNot: singleLine(200),
  paths: z.array(singleLine(200)).min(1),
  ambiguous: z.boolean().default(false),
  extraLabels: z.array(nonAgentLabelSchema).default([]),
};

const prProposalSchema = z.object({
  ...baseProposalFields,
  kind: z.literal("pr"),
  brief: z.object({
    behavior: z.array(singleLine(200)).min(1),
    outOfScope: z.array(singleLine(200)).default([]),
    precedents: z.array(singleLine(200)).min(1),
    contracts: z.array(singleLine(200)).default([]),
    plan: z.array(singleLine(200)).min(1),
    verification: z.array(singleLine(200)).min(1),
  }),
});

const designProposalSchema = z.object({
  ...baseProposalFields,
  kind: z.literal("design"),
  design: z.object({
    options: z.array(singleLine(200)).min(2).max(3),
    recommendation: singleLine(200),
    prSequence: z.array(singleLine(200)).min(2).max(4),
    openQuestions: z.array(singleLine(200)).min(1).max(4),
  }),
});

export const proposalInputSchema = z.preprocess(
  (raw) =>
    raw && typeof raw === "object" && !Array.isArray(raw) && !("kind" in raw)
      ? { ...raw, kind: "pr" }
      : raw,
  z
    .discriminatedUnion("kind", [prProposalSchema, designProposalSchema])
    .refine(
      (proposal) => (proposal.run === undefined) !== (proposal.parent === undefined),
      "name exactly one source: `run` for a scout finding or `parent` for a follow-up",
    ),
);

export type ProposalInput = z.output<typeof proposalInputSchema>;

export type ProposalKind = ProposalInput["kind"];

export type ProposalTier = 1 | 2;

export type ProposalTierClassification = {
  tier: ProposalTier;
  reasons: string[];
  protectedPaths: string[];
  mechanisms: MechanismClassification;
  slices: string[];
};

export const isTier1DocPath = (filePath: string): boolean => {
  const normalized = normalizeRepoPath(filePath);
  return !GLOB_CHAR_PATTERN.test(normalized) && TIER1_DOC_PATTERN.test(normalized);
};

/**
 * A pull request proposal near its scout finding, with nothing left to decide, is ready for a work
 * session; designs, ambiguous proposals, and follow-ups deeper than `MAX_READY_DEPTH` wait for the
 * maintainer.
 */
export const targetLabelFor = (
  proposal: Pick<ProposalInput, "kind" | "ambiguous">,
  depth: number,
) =>
  proposal.kind === "pr" && depth <= MAX_READY_DEPTH && !proposal.ambiguous
    ? AGENT_LABELS.ready
    : AGENT_LABELS.proposed;

export const classifyProposalTier = ({
  paths,
  ambiguous,
  kind = "pr",
}: {
  paths: readonly string[];
  ambiguous: boolean;
  kind?: ProposalKind;
}): ProposalTierClassification => {
  const normalizedPaths = [...new Set(paths.map(normalizeRepoPath))];
  const protectedPaths = findProtectedPaths(normalizedPaths);
  const mechanisms = classifyChangedPaths({ paths: normalizedPaths });
  const slices = [...new Set(normalizedPaths.map(areaForPath))].sort();
  const hasGlobs = normalizedPaths.some((filePath) => GLOB_CHAR_PATTERN.test(filePath));
  const allTier1Docs = !hasGlobs && normalizedPaths.every(isTier1DocPath);
  const allTestsInOneSlice =
    !hasGlobs &&
    slices.length === 1 &&
    normalizedPaths.every((filePath) => TEST_FILE_PATTERN.test(filePath));

  const reasons: string[] = [];
  if (kind === "design") {
    reasons.push(`architecture design or multi-PR proposal (${AGENT_LABELS.design})`);
  }
  if (ambiguous) {
    reasons.push("proposal marks an unresolved ambiguity or product decision");
  }
  if (protectedPaths.length > 0) {
    reasons.push(`touches protected path(s): ${protectedPaths.join(", ")}`);
  }
  if (hasGlobs) {
    reasons.push("uses wildcard path globs rather than explicit files");
  }
  if (mechanisms.risk === "extends") {
    reasons.push(
      `extends mechanism contract(s): ${mechanisms.matched
        .filter((entry) => entry.impact === "extends")
        .map((entry) => entry.mechanism.id)
        .join(", ")}`,
    );
  }
  if (!allTier1Docs && !allTestsInOneSlice) {
    reasons.push("changes production, config, root/record docs, or multi-slice code");
  }

  return {
    tier: reasons.length === 0 ? 1 : 2,
    reasons,
    protectedPaths,
    mechanisms,
    slices,
  };
};
