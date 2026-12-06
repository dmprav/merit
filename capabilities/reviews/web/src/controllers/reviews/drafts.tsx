import { z } from "zod";

import { createRecordDrafts } from "@merit/drafts";
import { saveReviewRequestSchema } from "@merit/reviews/api";
import { reviewIdSchema } from "@merit/reviews/domain";

const text = z.string();
const baseline = saveReviewRequestSchema.shape;
export const reviewDraftSchema = z.object({
  mode: z.enum(["record", "edit"]),
  id: reviewIdSchema,
  revision: baseline.expectedRevision,
  applicationVersion: baseline.expectedApplicationVersion,
  criteriaVersion: baseline.expectedCriteriaVersion,
  assessmentVersion: z.number().int().positive().optional(),
  requestId: reviewIdSchema.nullable().optional(),
  previousId: reviewIdSchema.nullable().optional(),
  openingContactId: text.optional(),
  values: z.object({
    contactId: text,
    applicationVersion: text,
    criteriaVersion: text,
    date: text,
    position: text,
    amount: text,
    reasoning: text,
    observations: z.array(z.object({ criterionId: z.uuid().nullable(), criterion: text, text })),
    note: text,
  }),
});

export type ReviewDraft = z.infer<typeof reviewDraftSchema>;

export type ReviewFormValues = ReviewDraft["values"];

// Older recordings cannot distinguish an opening reviewer from a picked reviewer.
export const reviewDraftOpening = ({ mode, id, openingContactId, values }: ReviewDraft) => ({
  mode,
  id,
  contactId: openingContactId ?? (mode === "edit" ? values.contactId : ""),
});

export const {
  DraftContext,
  useDraftStore: useReviewDraftStore,
  useRecordDrafts: useReviewDrafts,
} = createRecordDrafts<ReviewDraft>("reviews", {
  version: 1,
  schema: reviewDraftSchema,
});
