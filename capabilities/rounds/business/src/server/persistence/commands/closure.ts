import { and, eq, sql } from "drizzle-orm";

import { recordAuditEvent } from "@merit/audit/server/record";
import { actorProvenance, type Actor } from "@merit/identity";

import type { RoundClosureSummary } from "../../../domain/closure";
import { roundAuditActions } from "../../../domain/preparation";
import { fundingRounds } from "../schema";
import type { LockedFundingRound } from "./locks";

export const readRoundForClosure = async ({
  tx,
  organizationId,
  roundId,
}: LockedFundingRound<"update">) => {
  const [row] = await tx
    .select({
      title: fundingRounds.title,
      revision: fundingRounds.revision,
      endedAt: fundingRounds.endedAt,
    })
    .from(fundingRounds)
    .where(and(eq(fundingRounds.organizationId, organizationId), eq(fundingRounds.id, roundId)));
  return row;
};

export const recordRoundClosure = async (
  { tx, organizationId, roundId }: LockedFundingRound<"update">,
  {
    round,
    summary,
    actor,
    name,
    endedAt,
  }: {
    round: { title: string; revision: number };
    summary: RoundClosureSummary;
    actor: Actor;
    name: string | null;
    endedAt: Date;
  },
) => {
  await tx
    .update(fundingRounds)
    .set({ endedAt, revision: sql`${fundingRounds.revision} + 1` })
    .where(and(eq(fundingRounds.organizationId, organizationId), eq(fundingRounds.id, roundId)));
  await recordAuditEvent(tx, {
    organizationId,
    actor: { userId: actor.userId, name, provenance: actorProvenance(actor) },
    action: roundAuditActions.end,
    target: { type: "round", id: roundId, name: round.title, revision: round.revision + 1 },
    context: { roundId },
    recordedAt: endedAt,
    details: {
      funded: summary.funded,
      declined: summary.declined,
      committed: summary.committed,
      closedReviews: summary.outstandingReviews,
    },
  });
};
