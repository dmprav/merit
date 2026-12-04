import { z } from "zod";

import { moneyDataSchema } from "@merit/money";
import { publicIdSchema } from "@merit/public-id";

export const roundClosureSummarySchema = z.object({
  token: z.hash("sha256"),
  endedAt: z.iso.datetime().nullable(),
  funded: z.number().int().nonnegative(),
  declined: z.number().int().nonnegative(),
  committed: moneyDataSchema,
  outstandingReviews: z.number().int().nonnegative(),
  unresolved: z.array(
    z.object({
      publicId: publicIdSchema,
      title: z.string(),
      reason: z.enum(["undecided", "deferred", "conditions"]),
      conditions: z.string().optional(),
      decisionRevision: z.number().int().nonnegative(),
    }),
  ),
});

export type RoundClosureSummary = z.infer<typeof roundClosureSummarySchema>;
