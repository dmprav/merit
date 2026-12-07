import { z } from "zod";

import { decodeApplicationMaterial, materialVersionSchema } from "@merit/applications/domain";
import { provenanceSchema } from "@merit/identity";
import { moneyDataSchema } from "@merit/money";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import {
  compareReviewBasis,
  reviewBasisComparisonSchema,
  reviewFreshness,
  type ReviewBasis,
} from "../basis";
import { assessmentPositionSchema, type reviewCriteriaSchema } from "../reviews";
import { citationObject, sectionContent, claimSchema, aiReviewLimits } from "./ai-review-contract";

export {
  aiReviewLimits,
  wholeApplicationTitle,
  aiCitationSourceSchema,
  aiReviewOutputSchema,
  aiReviewOutputJsonSchema,
  type AiReviewOutput,
  type AiReviewInput,
  aiReviewInput,
  isVerbatimQuote,
  type AiReviewOutputError,
  verifyAiReviewOutput,
  type AiReviewerRequest,
  type AiReviewer,
} from "./ai-review-contract";

/** Why an AI review cannot be run now. */
export const aiReviewAvailabilitySchema = z.enum([
  "available",
  "round_ended",
  "consent_required",
  "provider_unconfigured",
  "withdrawn",
  "rate_limited",
  "too_large",
]);

export type AiReviewAvailability = z.infer<typeof aiReviewAvailabilitySchema>;

/** What a page can know up front: the shared limit and the input size only surface once a run is accepted. */
export type AiReviewPageAvailability = Exclude<AiReviewAvailability, "rate_limited" | "too_large">;

/** Web, MCP and chat share the same workspace opt-in for every live review. */
export const aiReviewAvailability = (facts: {
  workspaceKind: "standard" | "demo";
  withdrawn: boolean;
  roundEnded?: boolean;
  providerConfigured: boolean;
  consent: boolean;
  /** The shared limit and the input size are checked later, once the run is accepted. */
}): AiReviewPageAvailability => {
  if (facts.roundEnded) {
    return "round_ended";
  }
  if (facts.withdrawn) {
    return "withdrawn";
  }
  if (!facts.providerConfigured) {
    return "provider_unconfigured";
  }
  return facts.consent ? "available" : "consent_required";
};

/** A saved citation also names the question it quotes, as worded in the version the review read. */
const savedCitationSchema = citationObject.extend({ label: z.string().nullable() });

const sectionSchema = z.object({
  criterionId: z.uuid().nullable(),
  title: z.string().min(1),
  ...sectionContent,
  claims: z
    .array(
      claimSchema.extend({
        citations: z.array(savedCitationSchema).min(1).max(aiReviewLimits.citationsPerClaim),
      }),
    )
    .max(aiReviewLimits.itemsPerList),
});

/**
 * The question text each submission answer had in one material version, by question ID. A field
 * citation or an unknown ID has no entry.
 */
export const aiQuestionLabels = (materialContent: unknown): ReadonlyMap<string, string> =>
  new Map(
    (decodeApplicationMaterial(materialContent).submission?.answers ?? []).map((answer) => [
      answer.questionId,
      answer.question,
    ]),
  );

export const aiReviewSchema = z.object({
  id: z.uuid(),
  applicationVersion: materialVersionSchema,
  criteriaVersion: criteriaVersionSchema,
  provider: z.string().min(1),
  model: z.string().min(1),
  runBy: z.object({ userId: z.string(), name: z.string() }),
  provenance: provenanceSchema,
  recordedAt: z.string(),
  position: assessmentPositionSchema,
  amount: moneyDataSchema,
  reasoning: z.string().min(1),
  criteria: z.array(sectionSchema).min(1),
  questions: z.array(z.string()),
});

export type AiReview = z.infer<typeof aiReviewSchema>;

/** A stored run with the criteria content it was written against; freshness needs it. */
export type AiReviewRecord = AiReview & {
  recordedCriteria: z.infer<typeof reviewCriteriaSchema> | null;
};

export const aiReviewEntrySchema = aiReviewSchema.extend({
  basisComparison: reviewBasisComparisonSchema,
  freshness: z.enum(["current", "outdated", "unknown"]),
});

export type AiReviewEntry = z.infer<typeof aiReviewEntrySchema>;

/** Freshness uses the same policy as assessments, unchanged. */
export const aiReviewEntry = (
  { recordedCriteria, ...review }: AiReviewRecord,
  current: ReviewBasis,
): AiReviewEntry => {
  const basisComparison = compareReviewBasis(
    {
      applicationVersion: review.applicationVersion,
      criteriaVersion: review.criteriaVersion,
      criteria: recordedCriteria,
    },
    current,
  );
  return { ...review, basisComparison, freshness: reviewFreshness(basisComparison) };
};

/** What the latest earlier run was worth when a new one saved; `undefined` means there was none. */
export const aiReviewPrior = (
  latest: ReviewBasis | undefined,
  current: ReviewBasis,
): "none" | AiReviewEntry["freshness"] =>
  latest ? reviewFreshness(compareReviewBasis(latest, current)) : "none";

/** Only these identifiers travel in the Temporal input. */
export type AiReviewRunWork = { organizationId: string; runId: string };
