import { z } from "zod";

import { moneyDataSchema } from "@merit/money";
import { publicIdSchema } from "@merit/public-id";

export const roundClosureSummarySchema = z.object({
  token: z.hash("sha256"),
  endedAt: z.iso.datetime().nullable(),
  /** The name recorded with the `round.ended` event; null while the round is open. */
  endedBy: z.string().nullable(),
  funded: z.number().int().nonnegative(),
  declined: z.number().int().nonnegative(),
  committed: moneyDataSchema,
  outstandingReviews: z.number().int().nonnegative(),
  /** Applications funded with conditions whose current decision's conditions were confirmed met. */
  conditionsConfirmed: z.array(z.object({ publicId: publicIdSchema, title: z.string() })),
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

/** What stops a round from ending: an application still undecided, deferred or awaiting conditions. */
export const closureBlocker = (summary: Pick<RoundClosureSummary, "unresolved">) =>
  summary.unresolved.length > 0 ? ("unresolved" as const) : null;
