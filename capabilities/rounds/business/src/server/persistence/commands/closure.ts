import { eq, sql } from "drizzle-orm";

import { recordAuditEvent } from "@merit/audit/server/record";
import { actorProvenance, type Actor } from "@merit/auth";
import type { Transaction } from "@merit/db";

import type { RoundClosureSummary } from "../../../domain/closure";
import { roundAuditActions } from "../../../domain/preparation";
import { fundingRounds } from "../schema";

export const readRoundForClosure = async (tx: Transaction, id: string) => {
  const [row] = await tx.select().from(fundingRounds).where(eq(fundingRounds.id, id));
  return row;
};

export const recordRoundClosure = async (
  tx: Transaction,
  round: typeof fundingRounds.$inferSelect,
  summary: RoundClosureSummary,
  actor: Actor,
  name: string | null,
  endedAt: Date,
) => {
  await tx
    .update(fundingRounds)
    .set({ endedAt, revision: sql`${fundingRounds.revision} + 1` })
    .where(eq(fundingRounds.id, round.id));
  await recordAuditEvent(tx, {
    organizationId: round.organizationId,
    actor: { userId: actor.userId, name, provenance: actorProvenance(actor) },
    action: roundAuditActions.end,
    target: { type: "round", id: round.id, name: round.title, revision: round.revision + 1 },
    context: { roundId: round.id },
    recordedAt: endedAt,
    details: {
      funded: summary.funded,
      declined: summary.declined,
      committed: summary.committed,
      closedReviews: summary.outstandingReviews,
    },
  });
};
