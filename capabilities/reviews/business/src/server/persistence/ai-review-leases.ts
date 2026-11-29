import { and, eq, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";
import {
  admitProviderCall,
  finishProviderCall,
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

/**
 * Hold the one provider call for this run, or report that it is already running or that the
 * workspace cannot spend another call. The caller's transaction already holds the case only for
 * this short read; the provider call happens after it commits.
 */
export const claimAiReviewRun = async (
  tx: Transaction,
  input: { organizationId: string; caseId: string; runId: string; userId: string },
) => {
  const refusal = await providerAdmissionRefusal(tx, input.organizationId);
  await deleteExpiredLeases(tx, input.organizationId, input.runId);
  if (refusal) {
    return { status: "rate_limited" } as const;
  }
  const [lease] = await tx
    .select({
      live: sql<boolean>`${aiReviewRunLeases.claimedAt} > statement_timestamp() - ${leaseWindow}`,
    })
    .from(aiReviewRunLeases)
    .where(
      and(
        eq(aiReviewRunLeases.organizationId, input.organizationId),
        eq(aiReviewRunLeases.runId, input.runId),
      ),
    );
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
  if (lease) {
    await tx
      .update(aiReviewRunLeases)
      .set({ claimedAt: sql`statement_timestamp()`, admissionId: admitted.id })
      .where(
        and(
          eq(aiReviewRunLeases.organizationId, input.organizationId),
          eq(aiReviewRunLeases.runId, input.runId),
        ),
      );
  } else {
    await tx.insert(aiReviewRunLeases).values({
      organizationId: input.organizationId,
      runId: input.runId,
      caseId: input.caseId,
      userId: input.userId,
      claimedAt: sql`statement_timestamp()`,
      admissionId: admitted.id,
    });
  }
  return { status: "claimed" } as const;
};

/** Drop the run's lease and finish its admission. A run that already released changes nothing. */
export const releaseAiReviewLease = async (
  tx: Transaction,
  organizationId: string,
  runId: string,
) => {
  const [lease] = await tx
    .delete(aiReviewRunLeases)
    .where(
      and(eq(aiReviewRunLeases.organizationId, organizationId), eq(aiReviewRunLeases.runId, runId)),
    )
    .returning({ admissionId: aiReviewRunLeases.admissionId });
  if (lease) {
    await finishProviderCall(tx, lease.admissionId);
  }
};
