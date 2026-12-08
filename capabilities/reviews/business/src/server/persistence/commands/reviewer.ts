import { and, desc, eq, inArray, sql } from "drizzle-orm";

import { lockCaseRow, type LockedApplicationCase } from "@merit/applications/locks";
import { encodeProvenanceColumns } from "@merit/auth/persistence";
import { appUsers } from "@merit/auth/schema";
import type { Transaction } from "@merit/db";
import { actorProvenance, type Actor } from "@merit/identity";
import { lockWorkspaceRow, lockGrantActor } from "@merit/organizations/locks";
import { lockFundingRound } from "@merit/rounds/locks";

import { reviewAuditActions } from "../../../domain/audit-actions";
import type { ReviewerDraft } from "../../../domain/reviewer";
import { readReviewerRecord } from "../reviewer-records";
import {
  reviewerDraftObservations,
  reviewerDrafts,
  reviewAssignments,
  reviewerCommandReceipts,
} from "../reviewer-schema";
import { reviewRequests, reviewStates } from "../schema";
import { recordReviewAuditEvent } from "./audit-events";

export {
  queueReviewerInvitation,
  queueSubmissionMessage,
  finishReviewerMessage,
  retrySubmissionMessage,
  resetFailedReviewerMessage,
} from "./reviewer-message";

const assignmentLock = Symbol("locked reviewer assignment");

const lockAssignmentRow = async (
  locked: LockedApplicationCase & { authorityLocked?: never; assignmentId?: never },
  assignmentId: string,
): Promise<LockedReviewerAssignment | null> => {
  const [row] = await locked.tx
    .select({ id: reviewAssignments.id })
    .from(reviewAssignments)
    .where(
      and(
        eq(reviewAssignments.id, assignmentId),
        eq(reviewAssignments.caseId, locked.caseId),
        eq(reviewAssignments.organizationId, locked.organizationId),
      ),
    )
    .for("update");
  return row ? ({ ...locked, [assignmentLock]: true, assignmentId: row.id } as const) : null;
};

export type LockedReviewerAssignment = LockedApplicationCase & {
  readonly [assignmentLock]: true;
  readonly assignmentId: string;
};

const lockAssignmentResources = async (
  tx: Transaction,
  assignmentId: string,
  manager?: { slug: string; userId: string; caseId: string },
) => {
  const [target] = await tx
    .select({
      organizationId: reviewAssignments.organizationId,
      caseId: reviewAssignments.caseId,
      roundId: reviewRequests.criteriaRoundPublicId,
    })
    .from(reviewAssignments)
    .innerJoin(
      reviewRequests,
      and(
        eq(reviewRequests.caseId, reviewAssignments.caseId),
        eq(reviewRequests.id, reviewAssignments.requestId),
      ),
    )
    .where(eq(reviewAssignments.id, assignmentId));
  if (!target || (manager && manager.caseId !== target.caseId)) {
    return null;
  }
  const workspace = await lockWorkspaceRow(tx, manager ?? { id: target.organizationId }, "share");
  if (workspace?.organizationId !== target.organizationId) {
    return null;
  }
  const round = await lockFundingRound(workspace, target.roundId, "share");
  const locked = round && (await lockCaseRow(round, target.caseId));
  return locked && lockAssignmentRow(locked, assignmentId);
};

export const lockReviewerAssignment = async (
  tx: Transaction,
  assignmentId: string,
  userId: string,
) => {
  const locked = await lockAssignmentResources(tx, assignmentId);
  if (!locked) {
    return null;
  }
  const [user] = await locked.tx
    .select()
    .from(appUsers)
    .where(and(eq(appUsers.id, userId), eq(appUsers.active, true)))
    .for("share");
  const record = user && (await readReviewerRecord(locked.tx, locked.assignmentId));
  return record ? { locked: { ...locked, authorityLocked: true } as const, user, record } : null;
};

export const lockManagedReviewerAssignment = async (
  tx: Transaction,
  userId: string,
  input: { workspaceSlug: string; publicId: string; assignmentId: string },
) => {
  const locked = await lockAssignmentResources(tx, input.assignmentId, {
    slug: input.workspaceSlug,
    userId,
    caseId: input.publicId,
  });
  const access = locked && (await lockGrantActor(locked, userId));
  if (!access) {
    return null;
  }
  const record = await readReviewerRecord(access.tx, access.assignmentId);
  return record
    ? {
        record,
        actor: { ...access.actor, withdrawn: access.withdrawn, roundEnded: access.roundEnded },
      }
    : null;
};

export const reviewerReceipt = async (tx: Transaction, assignmentId: string, commandId: string) =>
  (
    await tx
      .select({
        action: reviewerCommandReceipts.action,
        resultRevision: reviewerCommandReceipts.resultRevision,
      })
      .from(reviewerCommandReceipts)
      .where(
        and(
          eq(reviewerCommandReceipts.assignmentId, assignmentId),
          eq(reviewerCommandReceipts.commandId, commandId),
        ),
      )
  )[0];

export const reviewerAcceptanceWasCleared = async (tx: Transaction, assignmentId: string) => {
  const [last] = await tx
    .select({ action: reviewerCommandReceipts.action })
    .from(reviewerCommandReceipts)
    .where(
      and(
        eq(reviewerCommandReceipts.assignmentId, assignmentId),
        inArray(reviewerCommandReceipts.action, ["accept", "clear_conflict"]),
      ),
    )
    .orderBy(desc(reviewerCommandReceipts.resultRevision))
    .limit(1);
  return last?.action === "clear_conflict";
};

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

export const recordReviewerEvent = async (
  tx: Transaction,
  input: {
    assignmentId: string;
    actor: Actor;
    name: string;
    action: keyof typeof reviewerActions;
    note?: string;
    revision?: number;
  },
) => {
  const record = await readReviewerRecord(tx, input.assignmentId);
  if (!record) {
    throw new Error("Reviewer assignment disappeared while recording its action");
  }
  await recordReviewAuditEvent(tx, {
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
};

export const recordReviewerReceipt = (
  tx: Transaction,
  input: Pick<
    typeof reviewerCommandReceipts.$inferInsert,
    "assignmentId" | "commandId" | "action"
  > & {
    revision: number;
  },
) =>
  tx.insert(reviewerCommandReceipts).values({
    assignmentId: input.assignmentId,
    commandId: input.commandId,
    action: input.action,
    resultRevision: input.revision,
  });

export const updateReviewerAssignment = (
  tx: Transaction,
  id: string,
  changes: Partial<typeof reviewAssignments.$inferInsert>,
) => tx.update(reviewAssignments).set(changes).where(eq(reviewAssignments.id, id));

const writeDraftObservations = async (
  tx: Transaction,
  assignmentId: string,
  observations: ReviewerDraft["observations"],
) => {
  await tx
    .delete(reviewerDraftObservations)
    .where(eq(reviewerDraftObservations.assignmentId, assignmentId));
  if (observations.length > 0) {
    await tx.insert(reviewerDraftObservations).values(
      observations.map((obs, position) => ({
        assignmentId,
        position,
        criterionId: obs.criterionId,
        criterion: obs.criterion,
        text: obs.text,
      })),
    );
  }
};

export const writeReviewerDraft = async (
  { tx, assignmentId: id }: LockedReviewerAssignment,
  changes: {
    content: ReviewerDraft;
    revision: number;
    lastCommandId: string | null;
    updatedAt: Date;
  },
) => {
  await tx
    .update(reviewerDrafts)
    .set({
      position: changes.content.position,
      amount: changes.content.amount,
      reasoning: changes.content.reasoning,
      note: changes.content.note,
      revision: changes.revision,
      lastCommandId: changes.lastCommandId,
      updatedAt: changes.updatedAt,
    })
    .where(eq(reviewerDrafts.assignmentId, id));
  await writeDraftObservations(tx, id, changes.content.observations);
};

export const updateParticipatingRequest = async (
  tx: Transaction,
  {
    caseId,
    requestId,
    status,
    actor,
    name,
    cause,
  }: {
    caseId: string;
    requestId: string;
    status: "outstanding" | "cancelled";
    actor: Actor;
    name: string;
    cause?: "application_withdrawn" | "round_ended";
  },
) => {
  const closed = status !== "outstanding";
  const provenance = closed ? encodeProvenanceColumns(actorProvenance(actor)) : null;
  await tx
    .update(reviewRequests)
    .set({
      status,
      closedByUserId: closed ? actor.userId : null,
      closedByName: closed ? name : null,
      closedByRecordedAt: closed ? new Date() : null,
      closedByProvenanceInterface: provenance?.interfaceValue ?? null,
      closedByProvenanceClientId: provenance?.clientId ?? null,
      closedCause: closed ? (cause ?? null) : null,
    })
    .where(and(eq(reviewRequests.caseId, caseId), eq(reviewRequests.id, requestId)));
  await tx
    .insert(reviewStates)
    .values({ caseId, revision: 1 })
    .onConflictDoUpdate({
      target: reviewStates.caseId,
      set: { revision: sql`${reviewStates.revision} + 1` },
    });
};

export const createReviewerAssignment = async (
  tx: Transaction,
  values: typeof reviewAssignments.$inferInsert,
  draft: ReviewerDraft,
) => {
  await tx.insert(reviewAssignments).values(values);
  await tx.insert(reviewerDrafts).values({
    assignmentId: values.id,
    position: draft.position,
    amount: draft.amount,
    reasoning: draft.reasoning,
    note: draft.note,
  });
  if (draft.observations.length > 0) {
    await tx.insert(reviewerDraftObservations).values(
      draft.observations.map((obs, position) => ({
        assignmentId: values.id,
        position,
        criterionId: obs.criterionId,
        criterion: obs.criterion,
        text: obs.text,
      })),
    );
  }
};

export const assignmentForRequest = async (tx: Transaction, caseId: string, requestId: string) =>
  (
    await tx
      .select()
      .from(reviewAssignments)
      .where(and(eq(reviewAssignments.caseId, caseId), eq(reviewAssignments.requestId, requestId)))
  )[0];

export const cancelParticipatingRequest = async (
  tx: Transaction,
  caseId: string,
  requestId: string,
  actor: Actor,
  name: string,
) => {
  const assignment = await assignmentForRequest(tx, caseId, requestId);
  if (assignment && assignment.status !== "cancelled") {
    await cancelReviewerAssignment(tx, assignment, actor, name);
  }
};

export const cancelReviewerAssignment = async (
  tx: Transaction,
  assignment: { id: string; revision: number },
  actor: Actor,
  name: string,
) => {
  await updateReviewerAssignment(tx, assignment.id, {
    status: "cancelled",
    revision: assignment.revision + 1,
  });
  await recordReviewerEvent(tx, {
    assignmentId: assignment.id,
    actor,
    name,
    action: "cancel",
  });
};
