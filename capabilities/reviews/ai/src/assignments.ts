import { z } from "zod";

import { applicationMaterialDataSchema } from "@merit/applications/api";
import {
  reviewerDraftSchema,
  reviewerProblems,
  reviewerStatuses,
  reviewerWorkSchema,
  reviewBasisComparisonSchema,
  reviewCriteriaSchema,
  reviewStateSchema,
} from "@merit/reviews/domain";

export const reviewerErrorSchema = z.object({
  status: z.enum(["not_found", "forbidden", "conflict", "invalid", "expired", "limited"]),
  error: z.enum(reviewerProblems).optional(),
});
const reviewerSummarySchema = z.object({
  endedAt: z.iso.datetime().nullable().optional(),
  id: z.uuid(),
  requestId: z.uuid(),
  revision: z.number().int().nonnegative(),
  status: z.enum(reviewerStatuses),
  reviewer: z.string(),
  hasSubmitted: z.boolean(),
  email: z.string(),
  applicationTitle: z.string(),
  applicant: z.string(),
  organization: z.string(),
  workspaceSlug: z.string(),
  dueDate: z.string().nullable(),
  managerName: z.string(),
  managerEmail: z.string(),
  applicationVersion: z.number().int(),
  criteriaVersion: z.number().int(),
  basisComparison: reviewBasisComparisonSchema,
  materialChanged: z.boolean(),
  criteriaChanged: z.boolean(),
  conflict: z.string(),
  delivery: z
    .enum(["pending", "sent", "failed"])
    .describe(
      "Invitation email status. 'sent' means the email sender accepted the message. Inbox receipt is unverified.",
    ),
  notification: z.enum(["pending", "sent", "failed"]).nullable(),
  expiresAt: z.string(),
});
export const disclosedSummarySchema = reviewerSummarySchema.extend({
  evidenceAvailable: z.boolean(),
});

export const reviewerSavedSchema = z.object({
  status: z.literal("ok"),
  assignment: reviewerSummarySchema,
});
export const reviewerListSchema = z.object({
  status: z.literal("ok"),
  assignments: z.array(reviewerSummarySchema),
});
export const reviewerPageSchema = z.object({
  status: z.literal("ok"),
  assignment: reviewerSummarySchema,
  material: applicationMaterialDataSchema.nullable(),
  criteria: reviewCriteriaSchema.nullable(),
  draft: z
    .object({ revision: z.number().int().nonnegative(), content: reviewerDraftSchema })
    .nullable(),
  assessment: reviewStateSchema.shape.assessments.element.nullable(),
  work: reviewerWorkSchema.describe(
    "Whether save_reviewer_draft and submit_reviewer_assessment can succeed now. When available is false, reason says why: action_unavailable until the assignment is accepted or while access is paused or ended; round_ended after the funding round has permanently ended; application_withdrawn while the application is withdrawn, which also refuses every respond_to_review action. Writes check again when they commit.",
  ),
});
export const reviewerRevisionSchema = z.object({
  status: z.literal("ok"),
  draftRevision: z.number().int().nonnegative(),
});
