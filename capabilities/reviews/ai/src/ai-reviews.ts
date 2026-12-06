import { z } from "zod";

import { defineActorTool } from "@merit/ai";
import type { Actor } from "@merit/identity";
import { publicIdSchema } from "@merit/public-id";
import {
  aiReviewRequestSchema,
  aiReviewOperationOkSchema,
  aiReviewRunRequestSchema,
  type ReviewService,
} from "@merit/reviews/api";
import { aiReviewAvailabilitySchema, aiReviewEntrySchema } from "@merit/reviews/domain";

const input = aiReviewRequestSchema
  .omit({ publicId: true })
  .extend({ applicationId: publicIdSchema });

/**
 * `expectedApplicationVersion` and `expectedCriteriaVersion` name the material a person approved
 * sending; a run that finds either has moved on sends nothing.
 */
const runInput = aiReviewRunRequestSchema
  .omit({ publicId: true })
  .extend({ applicationId: publicIdSchema });

const notFound = z.object({ status: z.literal("not_found") });

const runErrorSchema = z.union([
  notFound,
  z.object({
    status: z.literal("not_available"),
    availability: aiReviewAvailabilitySchema.exclude(["available", "rate_limited"]),
  }),
  z.object({
    status: z.literal("not_available"),
    availability: z.literal("rate_limited"),
    /** When the oldest call in the full hourly or daily window ages out. */
    retryAt: z.iso.datetime(),
  }),
  z.object({ status: z.literal("conflict") }),
]);

const lookup = input.extend({ runId: z.uuid() });

export type AiReviewRunOperations = Pick<ReviewService, "getAiReviewRun" | "cancelAiReviewRun">;

export const createAiReviewRunTools = (actor: Actor, reviews: AiReviewRunOperations) => [
  defineActorTool(
    "get_ai_review_run",
    {
      inputSchema: lookup,
      outputSchema: aiReviewOperationOkSchema,
      errorSchema: runErrorSchema,
      description:
        "Read one AI review run by its application and run ID. A saved run includes the review. Queued and running are still in progress. An unconfirmed provider outcome requires a person's decision before starting another run.",
    },
    ({ applicationId, ...request }) =>
      reviews.getAiReviewRun(actor, { ...request, publicId: applicationId }),
  ),
  defineActorTool(
    "cancel_ai_review_run",
    {
      inputSchema: lookup,
      outputSchema: aiReviewOperationOkSchema,
      errorSchema: runErrorSchema,
      description:
        "Cancel an outstanding AI review run for this application. Returns its final state if it already finished. Previously saved reviews stay readable.",
    },
    ({ applicationId, ...request }) =>
      reviews.cancelAiReviewRun(actor, { ...request, publicId: applicationId }),
  ),
];

export const createAiReviewTools = (
  actor: Actor,
  reviews: Pick<ReviewService, "startAiReviewRun" | "readAiReviews">,
) => [
  defineActorTool(
    "run_ai_review",
    {
      inputSchema: runInput,
      errorSchema: runErrorSchema,
      outputSchema: aiReviewOperationOkSchema,
      description:
        "Start an AI review of one application against its round's criteria. The run continues after this call returns. Supply a fresh UUID as runId for each intentional review and reuse it when retrying the same submission. Read the outcome with get_ai_review_run. Workspace consent and an available provider are required. Optional expectedApplicationVersion and expectedCriteriaVersion bind what the person approved.",
    },
    ({ applicationId, ...request }) =>
      reviews.startAiReviewRun(actor, { ...request, publicId: applicationId }),
  ),
  defineActorTool(
    "read_ai_reviews",
    {
      errorSchema: notFound,
      inputSchema: input,
      outputSchema: z.object({
        status: z.literal("ok"),
        applicationId: publicIdSchema,
        applicationVersion: z.number().int().positive(),
        aiReviews: z.array(aiReviewEntrySchema),
      }),
      description:
        "For program managers: read every saved AI review of an application, newest first, each with its model, who ran it, funding position and amount, reasoning, per-criterion evidence with verbatim citations, questions for the applicant and freshness against the current application and criteria. Cite an AI review as an AI review; it is not application material and not an assessment.",
    },
    async ({ applicationId, workspaceSlug }) => {
      const result = await reviews.readAiReviews(actor, { workspaceSlug, publicId: applicationId });
      return result.status === "ok"
        ? {
            status: "ok" as const,
            applicationId,
            applicationVersion: result.applicationVersion,
            aiReviews: result.reviews,
          }
        : result;
    },
  ),
];
