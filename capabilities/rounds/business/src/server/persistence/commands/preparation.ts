import { and, eq, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";
import { actorProvenance, type Actor } from "@merit/identity";
import type { LockedWorkspace } from "@merit/organizations/locks";

import { encodeRound, type FundingRoundData } from "../../../domain/encoding";
import type { FundingRound } from "../../../domain/model";
import {
  prepareRoundChange,
  roundAuditActions,
  type RoundChange,
} from "../../../domain/preparation";
import {
  fundingRounds,
  roundCreationReceipts,
  criteriaVersions,
  criteriaVersionItems,
} from "../schema";
import { recordRoundAuditEvent } from "./audit-events";
import type { lockPreparationRoundAccess } from "./locks";

type PreparationState = NonNullable<Awaited<ReturnType<typeof lockPreparationRoundAccess>>>;

type CreationWorkspace = LockedWorkspace & { readonly workspaceMode: "update" };

export const readCreationReceipt = async (
  { tx, organizationId }: CreationWorkspace,
  requestId: string,
) => {
  const [row] = await tx
    .select({ publicId: roundCreationReceipts.publicId })
    .from(roundCreationReceipts)
    .where(
      and(
        eq(roundCreationReceipts.organizationId, organizationId),
        eq(roundCreationReceipts.requestId, requestId),
      ),
    );

  return row;
};

const roundColumns = (snapshot: FundingRoundData) => ({
  title: snapshot.title,
  purpose: snapshot.purpose,
  managerName: snapshot.manager,
  currency: snapshot.currency,
  budgetMinorUnits: snapshot.budget?.minorUnits ?? null,
  meetingDate: snapshot.meetingDate,
  snapshotDate: snapshot.snapshotDate,
  decisionStatus: snapshot.decisionStatus,
  criteriaVersion: snapshot.criteriaVersion,
});

const insertCriteriaHistoryEntries = async (
  tx: Transaction,
  roundPublicId: string,
  history: FundingRoundData["criteriaHistory"],
) => {
  if (history.length === 0) {
    return;
  }
  const inserted = await tx
    .insert(criteriaVersions)
    .values(history.map((entry) => ({ roundPublicId, version: entry.version })))
    .onConflictDoNothing()
    .returning({ version: criteriaVersions.version });
  const added = new Set(inserted.map((row) => row.version));
  const items = history
    .filter((entry) => added.has(entry.version))
    .flatMap((entry) =>
      entry.criteria.map((criterion, position) => ({
        roundPublicId,
        version: entry.version,
        position,
        id: criterion.id,
        title: criterion.title,
        description: criterion.description ?? null,
      })),
    );
  if (items.length > 0) {
    await tx.insert(criteriaVersionItems).values(items);
  }
};

export const insertPreparedRound = async (
  tx: Transaction,
  values: {
    organizationId: string;
    managerUserId: string | null;
    snapshot: FundingRoundData;
  },
) => {
  const { snapshot, ...identity } = values;
  const [row] = await tx
    .insert(fundingRounds)
    .values({
      ...identity,
      id: snapshot.id,
      ...roundColumns(snapshot),
      budgetEstablished: snapshot.budget !== null,
    })
    .returning();
  if (!row) {
    throw new Error("Failed to insert prepared round.");
  }
  await insertCriteriaHistoryEntries(tx, row.id, snapshot.criteriaHistory);
  return row;
};

/**
 * A dated budget or criteria change to a prepared demo round, replayed through the same rules as
 * an edit. The round row already holds the final state; this writes the history that led to it,
 * takes the next revision, and returns the round as the change left it.
 */
export const recordPreparedRoundChange = async (
  tx: Transaction,
  values: {
    organizationId: string;
    round: FundingRound;
    change: Extract<RoundChange, { section: "budget" | "criteria" }>;
    actorUserId: string;
    recordedAt: Date;
  },
) => {
  const prepared = prepareRoundChange(values.round, values.change, { budgetPreviouslySet: true });
  if (!prepared.ok || !prepared.changed) {
    throw new Error(`Prepared round change was not applied: ${values.change.section}`);
  }
  const [row] = await tx
    .update(fundingRounds)
    .set({ revision: sql`${fundingRounds.revision} + 1` })
    .where(
      and(
        eq(fundingRounds.id, values.round.id),
        eq(fundingRounds.organizationId, values.organizationId),
      ),
    )
    .returning({ revision: fundingRounds.revision });
  if (!row) {
    throw new Error("Prepared round not found.");
  }
  await recordRoundChange(tx, {
    organizationId: values.organizationId,
    publicId: values.round.id,
    revision: row.revision,
    actorUserId: values.actorUserId,
    provenance: null,
    action: prepared.action,
    reason: prepared.reason,
    before: encodeRound(values.round),
    after: encodeRound(prepared.round),
    recordedAt: values.recordedAt,
  });
  return prepared.round;
};

const writePreparedRound = async (
  tx: Transaction,
  publicId: string,
  values: {
    snapshot: FundingRoundData;
    managerUserId: string | null;
    revision: number;
  },
) => {
  await insertCriteriaHistoryEntries(tx, publicId, values.snapshot.criteriaHistory);
  await tx
    .update(fundingRounds)
    .set({
      ...roundColumns(values.snapshot),
      managerUserId: values.managerUserId,
      revision: values.revision,
      budgetEstablished: values.snapshot.budget !== null,
      budgetPreviouslyEstablished: sql`${fundingRounds.budgetPreviouslyEstablished} OR ${fundingRounds.budgetEstablished}`,
    })
    .where(eq(fundingRounds.id, publicId));
};

const recordRoundChange = async (
  tx: Transaction,
  values: {
    organizationId: string;
    publicId: string;
    revision: number;
    actorUserId: string;
    provenance: ReturnType<typeof actorProvenance> | null;
    action: keyof typeof roundAuditActions;
    reason?: string | null;
    before?: FundingRoundData;
    after?: FundingRoundData;
    recordedAt?: Date;
  },
) => {
  await recordRoundAuditEvent(tx, {
    organizationId: values.organizationId,
    actor: { userId: values.actorUserId, provenance: values.provenance },
    action: roundAuditActions[values.action],
    recordedAt: values.recordedAt,
    target: {
      type: "round",
      id: values.publicId,
      revision: values.revision,
      name: (values.after ?? values.before)?.title,
    },
    context: { roundId: values.publicId },
    details: {
      reason: values.reason ?? null,
      before: values.before ?? null,
      after: values.after ?? null,
    },
  });
};

export const recordPreparationCreation = async (
  { tx, organizationId }: CreationWorkspace & { readonly authorityLocked: true },
  round: FundingRound,
  actor: Actor,
  requestId: string,
  budgetReason?: string,
) => {
  const snapshot = encodeRound(round);
  const saved = await insertPreparedRound(tx, {
    organizationId,
    snapshot,
    managerUserId: actor.userId,
  });
  await tx.insert(roundCreationReceipts).values({ organizationId, publicId: saved.id, requestId });
  await recordRoundChange(tx, {
    organizationId,
    publicId: saved.id,
    revision: 0,
    actorUserId: actor.userId,
    provenance: actorProvenance(actor),
    action: "create",
    reason: budgetReason,
    after: snapshot,
  });
  return saved.id;
};

/** Unchanged saves preserve their revision. */
export const recordPreparationChange = async (
  current: PreparationState,
  change: Omit<Extract<ReturnType<typeof prepareRoundChange>, { ok: true }>, "ok">,
  actor: Actor,
) => {
  if (!change.changed) {
    return current.revision;
  }

  const snapshot = encodeRound(change.round);
  const revision = current.revision + 1;
  await writePreparedRound(current.tx, current.id, {
    snapshot,
    managerUserId: change.round.managerUserId ?? null,
    revision,
  });
  await recordRoundChange(current.tx, {
    organizationId: current.organizationId,
    publicId: current.id,
    revision,
    actorUserId: actor.userId,
    provenance: actorProvenance(actor),
    action: change.action,
    reason: change.reason,
    before: encodeRound(current.round),
    after: snapshot,
  });
  return revision;
};

/** The caller has checked revision and emptiness. */
export const recordPreparationDeletion = async (current: PreparationState, actor: Actor) => {
  await recordRoundChange(current.tx, {
    organizationId: current.organizationId,
    publicId: current.id,
    revision: current.revision + 1,
    actorUserId: actor.userId,
    provenance: actorProvenance(actor),
    action: "delete",
    before: encodeRound(current.round),
  });
  await current.tx.delete(fundingRounds).where(eq(fundingRounds.id, current.id));
};
