import type { z } from "zod";

import { defineActorTool } from "@merit/ai";
import { writeErrorSchema, revision } from "@merit/ai/contracts";
import type { Actor } from "@merit/auth";
import { publicIdSchema } from "@merit/db/identifiers";
import { saveReviewRequestSchema, type ReviewService } from "@merit/reviews/api";
import { reviewChanges } from "@merit/reviews/domain";

import { reviewSavedSchema } from "./responses";

export const createManagerReviewTools = (
  actor: Actor,
  reviews: Pick<ReviewService, "saveReview">,
) => {
  const reviewBase = saveReviewRequestSchema
    .omit({ publicId: true, expectedRevision: true, change: true })
    .extend({ applicationId: publicIdSchema, expectedReviewRevision: revision });

  const tool = <Name extends string, Input extends z.output<typeof reviewBase>>(
    name: Name,
    description: string,
    action: string,
    inputSchema: z.ZodType<Input>,
  ) => {
    return defineActorTool(
      actor,
      name,
      {
        errorSchema: writeErrorSchema,
        description,
        inputSchema,
        outputSchema: reviewSavedSchema,
      },
      async ({
        applicationId,
        expectedReviewRevision,
        workspaceSlug,
        expectedApplicationVersion,
        expectedCriteriaVersion,
        ...fields
      }) => {
        const command = saveReviewRequestSchema.parse({
          workspaceSlug,
          publicId: applicationId,
          expectedRevision: expectedReviewRevision,
          expectedApplicationVersion,
          expectedCriteriaVersion,
          change: { ...fields, action },
        });
        const result = await reviews.saveReview(actor, command);
        return result.status === "ok"
          ? { status: "ok" as const, applicationId, reviewRevision: result.revision }
          : result;
      },
    );
  };

  return [
    tool(
      "request_review",
      "Track an outstanding review for a specific application and reviewer contact. If the user has not chosen a reviewer, leave the application unchanged and ask who should review it. Once the reviewer is identified, use their contactId. Recording the request sends no notification. Reuse id on retry.",
      reviewChanges.request.shape.action.value,
      reviewBase.extend(reviewChanges.request.omit({ action: true }).shape),
    ),
    tool(
      "cancel_review_request",
      "Cancel an outstanding review request; retain its history.",
      reviewChanges.cancel.shape.action.value,
      reviewBase.extend(reviewChanges.cancel.omit({ action: true }).shape),
    ),
    tool(
      "record_assessment",
      "Record an external reviewer’s assessment and its actual evidence bases. A committee’s final decision is not an assessment or a recommendation; record it with record_committee_decision. Use EUR minor units for a stated amount and null for an unstated amount. Unknown bases stay unknown. Attach observations with criterionId from the round criteria history when known; otherwise use null. Retain received labels and notes for removed criteria. Reuse id on retry.",
      reviewChanges.record.shape.action.value,
      reviewBase.extend(reviewChanges.record.omit({ action: true }).shape),
    ),
    tool(
      "correct_assessment",
      "Correct a recorded assessment with an explanation, preserving its previous version and attribution. Supply the amount in EUR minor units or null.",
      reviewChanges.edit.shape.action.value,
      reviewBase.extend(reviewChanges.edit.omit({ action: true }).shape),
    ),
  ];
};
