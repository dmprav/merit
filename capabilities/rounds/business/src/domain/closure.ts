import { z } from "zod";

import { publicIdSchema } from "@merit/db/identifiers";
import { moneyDataSchema } from "@merit/money";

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
