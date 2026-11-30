import { and, eq, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";

import {
  providerAdmissionLimits,
  type ProviderAdmissionRefusal,
} from "../../domain/provider-admission";
import { providerAdmissions, type ProviderCallKind } from "./membership-schema";

export { providerAdmissionLimits, type ProviderAdmissionRefusal, type ProviderCallKind };

/** A second conversation cannot become running while this person already has one. */
export class AssistantConversationBusy extends Error {
  constructor() {
    super("A conversation is already running.");
  }
}

const leaseWindow = sql`(${providerAdmissionLimits.leaseWindowMs}::int * interval '1 millisecond')`;

const providerLock = (organizationId: string) =>
  sql`select pg_advisory_xact_lock(hashtextextended(${`provider:${organizationId}`}, 0))`;

const userLock = (userId: string) =>
  sql`select pg_advisory_xact_lock(hashtextextended(${`assistant-user:${userId}`}, 0))`;

/** Serialize this workspace's admissions and review leases until the caller's transaction commits. */
export const lockProviderAdmissions = (tx: Transaction, organizationId: string) =>
  tx.execute(providerLock(organizationId));

export type ProviderAdmissionResult =
  | { ok: true; id: string }
  | { ok: false; reason: ProviderAdmissionRefusal };

/**
 * Lock this workspace's admissions, drop rows older than a day, and count the slots a new
 * call would use. The caller holds the transaction, so the advisory lock lasts until it commits.
 */
const countAdmissions = async (tx: Transaction, organizationId: string) => {
  await lockProviderAdmissions(tx, organizationId);
  // The runtime role can insert and finish a call. Dropping a day-old row is the one delete,
  // and it stays with the table owner so a member cannot clear the workspace's budget.
  await tx.execute(sql`select merit_prune_provider_admissions(${organizationId})`);
  const [counts] = await tx
    .select({
      inFlight: sql<number>`count(*) filter (where ${providerAdmissions.finishedAt} is null and ${providerAdmissions.startedAt} > statement_timestamp() - ${leaseWindow})::int`,
      hourly: sql<number>`count(*) filter (where ${providerAdmissions.startedAt} > statement_timestamp() - interval '1 hour')::int`,
      daily: sql<number>`count(*)::int`,
    })
    .from(providerAdmissions)
    .where(eq(providerAdmissions.organizationId, organizationId));
  return {
    inFlight: counts?.inFlight ?? 0,
    hourly: counts?.hourly ?? 0,
    daily: counts?.daily ?? 0,
  };
};

const refusalFor = (counts: {
  inFlight: number;
  hourly: number;
  daily: number;
}): ProviderAdmissionRefusal | null => {
  // A full hour or day does not clear when an in-flight call finishes, so those caps decide
  // first. Otherwise a workspace at its budget and still holding two calls looks merely busy,
  // and a turn waits for a slot that cannot admit it.
  if (counts.hourly >= providerAdmissionLimits.hourly) {
    return "hourly";
  }
  if (counts.daily >= providerAdmissionLimits.daily) {
    return "daily";
  }
  if (counts.inFlight >= providerAdmissionLimits.inFlight) {
    return "in_flight";
  }
  return null;
};

/**
 * Whether an admission would be refused, without inserting one. Hourly and daily are what
 * starting a conversation checks; an in-flight slot is taken only when a call is about to start.
 */
export const providerAdmissionRefusal = async (
  tx: Transaction,
  organizationId: string,
): Promise<ProviderAdmissionRefusal | null> =>
  refusalFor(await countAdmissions(tx, organizationId));

/** Admit one provider call, or refuse it. Runs inside the caller's transaction. */
export const admitProviderCall = async (
  tx: Transaction,
  input: { organizationId: string; userId: string; kind: ProviderCallKind },
): Promise<ProviderAdmissionResult> => {
  const reason = await providerAdmissionRefusal(tx, input.organizationId);
  if (reason) {
    return { ok: false, reason };
  }
  const [row] = await tx
    .insert(providerAdmissions)
    .values({
      organizationId: input.organizationId,
      userId: input.userId,
      kind: input.kind,
      startedAt: sql`statement_timestamp()`,
    })
    .returning({ id: providerAdmissions.id });
  if (!row) {
    throw new Error("Could not admit a provider call.");
  }
  return { ok: true, id: row.id };
};

/** Mark an admitted call finished. A second finish, or an unknown id, changes nothing. */
export const finishProviderCall = async (tx: Transaction, id: string) => {
  await tx
    .update(providerAdmissions)
    .set({ finishedAt: sql`statement_timestamp()` })
    .where(and(eq(providerAdmissions.id, id), sql`${providerAdmissions.finishedAt} is null`));
};

/**
 * Running assistant conversations for this person in every workspace. Row security would hide
 * the other workspaces, so the count is a security-definer function.
 */
export const countRunningAssistantConversations = async (tx: Transaction, userId: string) => {
  const counted = await tx.execute<{ count: number }>(
    sql`select merit_user_running_assistant_conversations(${userId})::int as count`,
  );
  return counted.rows[0]?.count ?? 0;
};

/**
 * Whether this person already has a running conversation. Holds the user lock until the
 * caller's transaction commits, so two transitions cannot both pass.
 */
export const assistantConversationBusy = async (tx: Transaction, userId: string) => {
  await tx.execute(userLock(userId));
  return (await countRunningAssistantConversations(tx, userId)) > 0;
};
