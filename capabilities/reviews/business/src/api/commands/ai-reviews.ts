import { z } from "zod";

import { materialVersionSchema } from "@merit/applications/domain";
import { workspaceSlugSchema } from "@merit/organizations/api";
import { publicIdSchema } from "@merit/public-id";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import { aiReviewEntrySchema, type AiReviewAvailability } from "../../domain/ai-review/ai-review";

/** Running and reading address one application, exactly like recording an assessment. */
export const aiReviewRequestSchema = z.strictObject({
  workspaceSlug: workspaceSlugSchema,
  publicId: publicIdSchema,
});

export type AiReviewRequest = z.infer<typeof aiReviewRequestSchema>;

/**
 * A run names itself, so a retry of the same run, after a lost response or a worker that died
 * after saving, returns the review it saved instead of asking the provider again. Every caller
 * generates one identity per run and reuses it only to retry that run.
 *
 * A caller that showed a person the material it would send names the application and criteria
 * versions it showed. A run that finds either has moved on sends nothing and answers `conflict`.
 * Callers that send the current material, as the web and MCP do, name none.
 */
export const aiReviewRunRequestSchema = aiReviewRequestSchema.extend({
  runId: z.uuid().toLowerCase(),
  expectedApplicationVersion: materialVersionSchema.optional(),
  expectedCriteriaVersion: criteriaVersionSchema.optional(),
});

export type AiReviewRunRequest = z.infer<typeof aiReviewRunRequestSchema>;

/** A run already made, found by its identity. */
export const aiReviewRunLookupSchema = aiReviewRunRequestSchema.pick({
  workspaceSlug: true,
  publicId: true,
  runId: true,
});

export type AiReviewRunLookup = z.infer<typeof aiReviewRunLookupSchema>;

/** The reasons a run is refused; `available` is the absence of one. */
export type AiReviewUnavailable = Exclude<AiReviewAvailability, "available">;

export type AiReviewReadResult =
  | {
      status: "ok";
      applicationVersion: number;
      reviews: z.output<typeof aiReviewEntrySchema>[];
    }
  | { status: "not_found" };

/** The identity of a submitted request is stable through every observed state. */
export const aiReviewRunSchema = z.union([
  z.object({
    runId: z.uuid(),
    state: z.enum(["queued", "running", "cancelled", "failed", "unconfirmed"]),
    retryAt: z.iso.datetime().optional(),
  }),
  z.object({ runId: z.uuid(), state: z.literal("saved"), review: aiReviewEntrySchema }),
]);

export type AiReviewRun = z.output<typeof aiReviewRunSchema>;

export const aiReviewOperationOkSchema = z.object({
  status: z.literal("ok"),
  run: aiReviewRunSchema,
});

export type AiReviewOperationResult =
  | z.output<typeof aiReviewOperationOkSchema>
  | { status: "not_found" }
  | { status: "conflict" }
  | { status: "not_available"; availability: Exclude<AiReviewUnavailable, "rate_limited"> }
  | { status: "not_available"; availability: "rate_limited"; retryAt: string };

export type { AiReviewRunWork } from "../../domain/ai-review/ai-review";
