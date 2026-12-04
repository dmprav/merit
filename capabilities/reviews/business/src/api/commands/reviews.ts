import { z } from "zod";

import { materialVersionSchema } from "@merit/applications/domain";
import { workspaceSlugSchema } from "@merit/organizations/api";
import { publicIdSchema } from "@merit/public-id";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import { reviewChangeSchema, type ReviewChangeError } from "../../domain/reviews";
import { reviewRevisionSchema } from "../../domain/versions";

export type ReviewSaveError = ReviewChangeError | "invalid_review" | "round_ended";

const workspace = z.strictObject({ workspaceSlug: workspaceSlugSchema });
export const saveReviewRequestSchema = workspace.extend({
  publicId: publicIdSchema,
  expectedRevision: reviewRevisionSchema,
  expectedApplicationVersion: materialVersionSchema,
  expectedCriteriaVersion: criteriaVersionSchema,
  change: reviewChangeSchema,
});

export type SaveReviewRequest = z.infer<typeof saveReviewRequestSchema>;
