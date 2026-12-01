import { and, eq, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";
import {
  admitProviderCall,
  finishProviderCall,
  lockProviderAdmissions,
  providerAdmissionLimits,
  providerAdmissionRefusal,
} from "@merit/organizations/provider-admission";

import { aiReviewRunLeases } from "./schema";

const leaseWindow = sql`(${providerAdmissionLimits.leaseWindowMs}::int * interval '1 millisecond')`;

const expired = sql`${aiReviewRunLeases.claimedAt} <= statement_timestamp() - ${leaseWindow}`;

/** Drop this workspace's leases that no longer hold a slot, except the run being taken over. */
const deleteExpiredLeases = (tx: Transaction, organizationId: string, runId: string) =>
  tx
    .delete(aiReviewRunLeases)
    .where(
      and(
        eq(aiReviewRunLeases.organizationId, organizationId),
        expired,
        sql`${aiReviewRunLeases.runId} <> ${runId}::uuid`,
      ),
    );

const runLease = (organizationId: string, runId: string) =>
  and(eq(aiReviewRunLeases.organizationId, organizationId), eq(aiReviewRunLeases.runId, runId));

const readLease = (tx: Transaction, organizationId: string, runId: string) =>
  tx
    .select({
      live: sql<boolean>`${aiReviewRunLeases.claimedAt} > statement_timestamp() - ${leaseWindow}`,
    })
    .from(aiReviewRunLeases)
    .where(runLease(organizationId, runId));

/** The workspace budget, counted without this command taking the admission lock itself. */
export const reviewAdmissionRefusal = (tx: Transaction, organizationId: string) =>
  providerAdmissionRefusal(tx, organizationId);

/**
 * Milliseconds of this run's lease still left, measured on the database clock. Undefined when
 * this run has no lease.
 */
export const reviewLeaseRemainingMs = async (
  tx: Transaction,
  organizationId: string,
  runId: string,
) => {
  const [lease] = await tx
    .select({
      remaining: sql<number>`(extract(epoch from (${aiReviewRunLeases.claimedAt} + ${leaseWindow} - statement_timestamp())) * 1000)::int`,
    })
    .from(aiReviewRunLeases)
    .where(runLease(organizationId, runId));
  return lease?.remaining;
};

/** A poll of a run that is already calling the provider, before a new call is admitted. */
export const aiReviewRunInProgress = async (
  tx: Transaction,
  organizationId: string,
  runId: string,
) => {
  const [lease] = await readLease(tx, organizationId, runId);
  return lease?.live === true;
};

/**
 * Hold the one provider call for this run, or report that it is already running or that the
 * workspace cannot spend another call. The caller's transaction already holds the case; the
 * provider lock is taken after that, and the provider call happens after this transaction commits.
 */
export const claimAiReviewRun = async (
  tx: Transaction,
  input: { organizationId: string; caseId: string; runId: string; userId: string },
) => {
  await lockProviderAdmissions(tx, input.organizationId);
  await deleteExpiredLeases(tx, input.organizationId, input.runId);
  const [lease] = await readLease(tx, input.organizationId, input.runId);
  // A call that is already running answers in progress even when its own admission fills a cap.
  if (lease?.live) {
    return { status: "in_progress" } as const;
  }
  const admitted = await admitProviderCall(tx, {
    organizationId: input.organizationId,
    userId: input.userId,
    kind: "ai_review",
  });
  if (!admitted.ok) {
    return { status: "rate_limited" } as const;
  }
  const claimedAt = sql`statement_timestamp()`;
  const claim = {
    caseId: input.caseId,
    userId: input.userId,
    claimedAt,
    admissionId: admitted.id,
  };
  // Admit drops admissions older than a day, and that delete cascades to the lease just read.
  // An update then matches nothing; insert the lease for the admission this call just created.
  const claimedRow = { claimedAt: aiReviewRunLeases.claimedAt };
  const [updated] = lease
    ? await tx
        .update(aiReviewRunLeases)
        .set(claim)
        .where(runLease(input.organizationId, input.runId))
        .returning(claimedRow)
    : [];
  const [held] =
    updated === undefined
      ? await tx
          .insert(aiReviewRunLeases)
          .values({ organizationId: input.organizationId, runId: input.runId, ...claim })
          .onConflictDoNothing()
          .returning(claimedRow)
      : [updated];
  if (held) {
    return { status: "claimed", admissionId: admitted.id, claimedAt: held.claimedAt } as const;
  }
  // The lease moved while this claim was being written. Do not call the provider without it.
  await finishProviderCall(tx, admitted.id);
  const [current] = await readLease(tx, input.organizationId, input.runId);
  return current?.live
    ? ({ status: "in_progress" } as const)
    : ({ status: "rate_limited" } as const);
};

/**
 * Finish the admission this claim holds. A newer lease for the same run is left in place, and
 * finishing is safe when this admission was already finished.
 */
export const releaseAiReviewLease = async (
  tx: Transaction,
  organizationId: string,
  runId: string,
  admissionId: string,
) => {
  await lockProviderAdmissions(tx, organizationId);
  await tx
    .delete(aiReviewRunLeases)
    .where(and(runLease(organizationId, runId), eq(aiReviewRunLeases.admissionId, admissionId)));
  await finishProviderCall(tx, admissionId);
};
