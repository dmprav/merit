import { and, eq, isNull, sql } from "drizzle-orm";

import { applicationCases } from "@merit/applications/schema";
import type { Database, Transaction } from "@merit/db";
import { fundingRounds } from "@merit/rounds/schema";

import { canReceiveSubmissionNotice, latestReviewerMessage } from "../reviewer-records";
import { reviewAssignments, reviewerMessages } from "../reviewer-schema";

const lockReviewerEmailQuota = (
  tx: Transaction,
  organizationId: string,
  kind: "invitation" | "submission",
) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`reviewer-${kind}s:${organizationId}`}, 0))`,
  );

const invitationEmailLimited = async (tx: Transaction, organizationId: string, email: string) => {
  await lockReviewerEmailQuota(tx, organizationId, "invitation");
  const [counts] = await tx
    .select({
      recent: sql<number>`count(*) filter (where ${reviewerMessages.createdAt} > statement_timestamp() - interval '1 minute' and ${reviewerMessages.recipient} = ${email})::int`,
      hourly: sql<number>`count(*) filter (where ${reviewerMessages.createdAt} > statement_timestamp() - interval '1 hour')::int`,
      daily: sql<number>`count(*)::int`,
    })
    .from(reviewerMessages)
    .innerJoin(reviewAssignments, eq(reviewAssignments.id, reviewerMessages.assignmentId))
    .where(
      and(
        eq(reviewAssignments.organizationId, organizationId),
        eq(reviewerMessages.kind, "invitation"),
        sql`${reviewerMessages.createdAt} > statement_timestamp() - interval '24 hours'`,
      ),
    );
  return Boolean(counts && (counts.recent || counts.hourly >= 20 || counts.daily >= 100));
};

/** The quota covers initial invitations and resends across every case in the workspace. */
export const queueReviewerInvitation = async (
  tx: Transaction,
  message: {
    organizationId: string;
    assignmentId: string;
    commandId: string;
    email: string;
    managerUserId: string;
  },
  prepareAssignment: () => Promise<unknown>,
) => {
  if (await invitationEmailLimited(tx, message.organizationId, message.email)) {
    return false;
  }
  await prepareAssignment();
  await tx.insert(reviewerMessages).values({
    id: message.commandId,
    assignmentId: message.assignmentId,
    kind: "invitation",
    deliveryManagerUserId: message.managerUserId,
    recipient: message.email,
    createdAt: sql`statement_timestamp()`,
  });
  return true;
};

export const queueSubmissionMessage = async (
  tx: Transaction,
  assignment: Pick<
    typeof reviewAssignments.$inferSelect,
    "id" | "organizationId" | "managerUserId" | "managerEmail"
  >,
  commandId: string,
) => {
  await lockReviewerEmailQuota(tx, assignment.organizationId, "submission");
  const result = await tx.execute<{ limited: boolean }>(
    sql`SELECT merit_reviewer_submission_limited(${assignment.id}) AS limited`,
  );
  if (result.rows[0]?.limited || !(await canReceiveSubmissionNotice(tx, assignment))) {
    return;
  }
  await tx.insert(reviewerMessages).values({
    id: commandId,
    assignmentId: assignment.id,
    kind: "submission",
    recipient: assignment.managerEmail,
    createdAt: sql`statement_timestamp()`,
  });
};

export const finishReviewerMessage = (
  db: Database,
  id: string,
  deliveryToken: string,
  status: "sent" | "failed",
) =>
  db.execute(sql`select public.merit_finish_reviewer_message(${id}, ${deliveryToken}, ${status})`);

/**
 * A manager retries a failed or stranded submission notice with a fresh delivery token
 * in the command's transaction. The message keeps its ID, so the provider's idempotency
 * key is unchanged, and the workflow's outcome is guarded by the new token.
 */
export const retrySubmissionMessage = async (tx: Transaction, assignmentId: string) => {
  const message = await latestReviewerMessage(tx, assignmentId, "submission");
  if (message && message.status !== "sent") {
    await tx.execute(sql`select public.merit_retry_reviewer_message(${message.id})`);
  }
};

/**
 * Put a failed message back to `pending` with a fresh delivery token so its workflow delivers it
 * again, as the assistant's retry of its own invitation does. Only the newest message of its kind
 * in a workspace the member can access resets.
 */
export const resetFailedReviewerMessage = async (tx: Database, messageId: string) => {
  // A delivery retry can start in the assistant's transaction, without a grant command's lock.
  const [activeRound] = await tx
    .select({ id: fundingRounds.id })
    .from(reviewerMessages)
    .innerJoin(reviewAssignments, eq(reviewAssignments.id, reviewerMessages.assignmentId))
    .innerJoin(applicationCases, eq(applicationCases.id, reviewAssignments.caseId))
    .innerJoin(fundingRounds, eq(fundingRounds.id, applicationCases.roundId))
    .where(and(eq(reviewerMessages.id, messageId), isNull(fundingRounds.endedAt)))
    .for("share", { of: fundingRounds });
  if (!activeRound) {
    return false;
  }
  const [row] = (
    await tx.execute<{ reset: boolean }>(
      sql`select public.merit_retry_reviewer_message(${messageId}) as reset`,
    )
  ).rows;
  return row?.reset === true;
};
