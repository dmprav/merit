import { and, eq, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";
import { actorProvenance, type Actor } from "@merit/identity";

import { closureBlocker, type RoundClosureSummary } from "../../../domain/closure";
import { roundAuditActions } from "../../../domain/preparation";
import { fundingRounds } from "../schema";
import { recordRoundAuditEvent } from "./audit-events";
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

type AuditActor = Parameters<typeof recordRoundAuditEvent>[1]["actor"];

/** The closure totals the `round.ended` event records. */
type ClosureTotals = Pick<
  RoundClosureSummary,
  "funded" | "declined" | "committed" | "outstandingReviews"
>;

type ClosureRecord = {
  round: { title: string; revision: number };
  summary: ClosureTotals;
  actor: AuditActor;
  endedAt: Date;
};

/** Ends the round and writes its `round.ended` event; the caller has applied the closure rules. */
const writeRoundClosure = async (
  tx: Transaction,
  { organizationId, roundId }: { organizationId: string; roundId: string },
  { round, summary, actor, endedAt }: ClosureRecord,
) => {
  await tx
    .update(fundingRounds)
    .set({ endedAt, revision: sql`${fundingRounds.revision} + 1` })
    .where(and(eq(fundingRounds.organizationId, organizationId), eq(fundingRounds.id, roundId)));
  await recordRoundAuditEvent(tx, {
    organizationId,
    actor,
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

export const recordRoundClosure = (
  locked: LockedFundingRound<"update">,
  { actor, name, ...closure }: Omit<ClosureRecord, "actor"> & { actor: Actor; name: string | null },
) =>
  writeRoundClosure(locked.tx, locked, {
    ...closure,
    actor: { userId: actor.userId, name, provenance: actorProvenance(actor) },
  });

/**
 * A dated closure of a prepared demo round, through the rules `endRound` applies: the round is
 * still open, its facts show no unsettled application and no outstanding review, and it ends no
 * earlier than the newest decision or confirmation it closes over. The caller reads the facts, as
 * `RoundClosureWork.readFacts` does for `endRound`. The actor is credited by their user name.
 */
export const endPreparedRound = async (
  tx: Transaction,
  value: {
    organizationId: string;
    roundId: string;
    actorUserId: string;
    endedAt: Date;
    readFacts: (round: { revision: number; endedAt: Date | null }) => Promise<{
      summary: ClosureTotals & Pick<RoundClosureSummary, "unresolved">;
      /** When the newest decision version or condition confirmation in the round was recorded. */
      latestActivityAt: Date | null;
    }>;
  },
) => {
  const [round] = await tx
    .select({
      title: fundingRounds.title,
      revision: fundingRounds.revision,
      endedAt: fundingRounds.endedAt,
    })
    .from(fundingRounds)
    .where(
      and(
        eq(fundingRounds.organizationId, value.organizationId),
        eq(fundingRounds.id, value.roundId),
      ),
    )
    .for("update");
  if (!round) {
    throw new Error("Prepared round not found.");
  }
  if (round.endedAt) {
    throw new Error("The prepared round has already ended.");
  }
  const { summary, latestActivityAt } = await value.readFacts(round);
  if (closureBlocker(summary) || summary.outstandingReviews > 0) {
    throw new Error("The prepared round has unsettled applications or outstanding reviews.");
  }
  if (latestActivityAt && value.endedAt < latestActivityAt) {
    throw new Error("The prepared round cannot end before its latest decision or confirmation.");
  }
  await writeRoundClosure(tx, value, {
    round,
    summary,
    actor: { userId: value.actorUserId, provenance: null },
    endedAt: value.endedAt,
  });
};
