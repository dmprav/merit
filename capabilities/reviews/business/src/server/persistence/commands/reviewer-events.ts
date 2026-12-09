import { sql } from "drizzle-orm";

import { materialVersions } from "@merit/applications/schema";
import type { Transaction } from "@merit/db";
import { actorProvenance, type Actor } from "@merit/identity";

import { reviewAuditActions } from "../../../domain/audit-actions";
import { reviewAssignments } from "../reviewer-schema";
import {
  assignmentMaterialJoin,
  assignmentRequestJoin,
  assignmentSummary,
  assignmentSummaryJoin,
  reviewerTargetTitle,
} from "../reviewer-target";
import { reviewRequests } from "../schema";
import {
  recordReviewAuditEvent,
  recordReviewAuditEvents,
  type ReviewAuditRecord,
} from "./audit-events";

const assignmentIdsMatch = (ids: string[]) =>
  sql`${reviewAssignments.id} = any(${sql.param(ids)}::uuid[])`;

const readReviewerEventRecords = (tx: Transaction, ids: string[]) =>
  tx
    .select({
      assignment: {
        id: reviewAssignments.id,
        organizationId: reviewAssignments.organizationId,
        caseId: reviewAssignments.caseId,
        requestId: reviewAssignments.requestId,
        revision: reviewAssignments.revision,
        status: reviewAssignments.status,
        acceptedAt: reviewAssignments.acceptedAt,
      },
      reviewer: reviewRequests.reviewer,
      applicationVersion: reviewRequests.applicationVersion,
      criteriaVersion: reviewRequests.criteriaVersion,
      criteriaRoundId: reviewRequests.criteriaRoundPublicId,
      title: reviewerTargetTitle,
    })
    .from(reviewAssignments)
    .innerJoin(reviewRequests, assignmentRequestJoin)
    .leftJoin(materialVersions, assignmentMaterialJoin)
    .leftJoin(assignmentSummary, assignmentSummaryJoin)
    .where(assignmentIdsMatch(ids));

const reviewerActions = {
  invite: reviewAuditActions.reviewerInvited,
  resend: reviewAuditActions.invitationRenewed,
  accept: reviewAuditActions.reviewerAccepted,
  decline: reviewAuditActions.reviewerDeclined,
  report_conflict: reviewAuditActions.conflictReported,
  clear_conflict: reviewAuditActions.conflictCleared,
  cancel: reviewAuditActions.accessEnded,
  reinstate: reviewAuditActions.reviewerReinstated,
} as const;

type ReviewerEventInput = {
  assignmentId: string;
  actor: Actor;
  name: string;
  action: keyof typeof reviewerActions;
  note?: string;
  revision?: number;
};

const reviewerEvent = (
  record: Awaited<ReturnType<typeof readReviewerEventRecords>>[number],
  input: ReviewerEventInput,
): ReviewAuditRecord => ({
  organizationId: record.assignment.organizationId,
  actor: {
    userId: input.actor.userId,
    name: input.name,
    provenance: actorProvenance(input.actor),
  },
  action:
    input.action === "decline" &&
    record.assignment.status !== "invited" &&
    record.assignment.acceptedAt
      ? reviewAuditActions.reviewerWithdrawn
      : reviewerActions[input.action],
  target: {
    type: "review_assignment",
    id: input.assignmentId,
    revision: input.revision ?? record.assignment.revision,
    name: record.title,
  },
  context: {
    roundId: record.criteriaRoundId,
    applicationId: record.assignment.caseId,
    assignmentId: input.assignmentId,
  },
  details: {
    note: input.note ?? "",
    requestId: record.assignment.requestId,
    reviewer: record.reviewer,
    applicationVersion: record.applicationVersion,
    criteriaVersion: record.criteriaVersion,
  },
});

export const recordReviewerEvent = async (tx: Transaction, input: ReviewerEventInput) => {
  const [record] = await readReviewerEventRecords(tx, [input.assignmentId]);
  if (!record) {
    throw new Error("Reviewer assignment disappeared while recording its action");
  }
  await recordReviewAuditEvent(tx, reviewerEvent(record, input));
};

/** Callers serialize participation changes with a case, round, or workspace lock. */
export const cancelReviewerAssignments = async (
  tx: Transaction,
  ids: string[],
  recorder: { actor: Actor; name: string; note?: string },
) => {
  if (!ids.length) {
    return;
  }
  await tx
    .update(reviewAssignments)
    .set({ status: "cancelled", revision: sql`${reviewAssignments.revision} + 1` })
    .where(assignmentIdsMatch(ids));
  const records = await readReviewerEventRecords(tx, ids);
  if (records.length !== ids.length) {
    throw new Error("Reviewer assignment disappeared while recording its action");
  }
  await recordReviewAuditEvents(
    tx,
    records.map((record) =>
      reviewerEvent(record, { ...recorder, assignmentId: record.assignment.id, action: "cancel" }),
    ),
  );
};
