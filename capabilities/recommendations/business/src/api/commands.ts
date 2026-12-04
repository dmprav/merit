import { z } from "zod";

import { workspaceSlugSchema } from "@merit/organizations/api";
import { publicIdSchema } from "@merit/public-id";

import { recommendationDataSchema } from "../domain/encoding";

export const saveRecommendationRequestSchema = z.strictObject({
  workspaceSlug: workspaceSlugSchema,
  publicId: publicIdSchema,
  expectedRevision: z.number().int().nonnegative(),
  expectedApplicationVersion: z.number().int().positive(),
  expectedCurrentAssessment: z
    .strictObject({ id: z.uuid(), version: z.number().int().positive() })
    .optional(),
  recommendation: recommendationDataSchema.omit({ author: true, recorded: true }),
});

export type SaveRecommendationRequest = z.infer<typeof saveRecommendationRequestSchema>;
