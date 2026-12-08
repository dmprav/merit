import { readCaseWithdrawn } from "@merit/applications/locks";
import { readContact } from "@merit/contacts/scope";
import type { Database, Transaction } from "@merit/db";
import { type Actor } from "@merit/identity";
import { assignmentScope, writeScoped } from "@merit/organizations/transactions";

import { reviewerActionSchema, type ReviewerParticipationService } from "../../api/reviewer";
import {
  decideParticipation,
  isInvitationExpired,
  resumptionProblem,
  type ParticipationAction,
  type ReviewerStatus,
} from "../../domain/reviewer";
import {
  lockReviewerAssignment,
  reviewerReceipt,
  recordReviewerEvent,
  recordReviewerReceipt,
  updateReviewerAssignment,
  updateParticipatingRequest,
} from "../persistence/commands/reviewer";
import { readReviewState } from "../persistence/commands/reviews";
import {
  reviewerIdentityCurrent,
  reviewerOwns,
  reviewerMembership,
  reviewerMembershipByEmail,
  type ReviewerRecord,
} from "../persistence/reviewer-records";
import { expires } from "./reviewer-invitations";

type ReviewerResponse = Parameters<ReviewerParticipationService["respond"]>[1];

const responseAcceptanceUpdate = (action: ReviewerResponse["action"], status: ReviewerStatus) => {
  if (action === "accept") {
    return { acceptedAt: new Date() };
  }
  // Older conflict clearances could leave an acceptance timestamp on an invitation.
  return action === "decline" && status === "invited" ? { acceptedAt: null } : {};
};

export const respondToReview = async (db: Database, actor: Actor, input: ReviewerResponse) => {
  const parsed = reviewerActionSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "invalid", error: "invalid_input" } as const;
  }
  const request = parsed.data;
  const scope = assignmentScope(actor.userId, request.assignmentId, request.workspaceSlug);
  return writeScoped(db, scope, async (tx) => {
    const access = await lockReviewerAssignment(tx, request.assignmentId, actor.userId);
    if (
      !access ||
      !reviewerOwns(access.record, actor.userId) ||
      !(await reviewerIdentityCurrent(tx, request.assignmentId, actor.userId))
    ) {
      return { status: "not_found" } as const;
    }
    const { locked, user, record } = access;
    const receipt = await reviewerReceipt(tx, request.assignmentId, request.commandId);
    if (receipt) {
      return receipt.action === request.action
        ? ({ status: "ok", id: request.assignmentId } as const)
        : ({ status: "conflict" } as const);
    }
    if (locked.roundEnded) {
      return { status: "invalid", error: "round_ended" } as const;
    }
    if (await readCaseWithdrawn(locked)) {
      return { status: "invalid", error: "application_withdrawn" } as const;
    }
    const assignment = record.assignment;
    if (assignment.revision !== request.expectedRevision) {
      return { status: "conflict" } as const;
    }
    if (isInvitationExpired(assignment)) {
      return { status: "expired" } as const;
    }
    const decision = decideParticipation(participation(assignment), request.action, request.note);
    if (!decision.ok) {
      return { status: "invalid", error: decision.error } as const;
    }
    const { status } = decision;
    const revision = assignment.revision + 1;
    const name = user.name ?? record.reviewer;
    if (status === "declined") {
      const { caseId, requestId } = assignment;
      await updateParticipatingRequest(tx, { caseId, requestId, status: "cancelled", actor, name });
    }
    await recordReviewerReceipt(tx, { ...request, revision });
    await recordReviewerEvent(tx, {
      assignmentId: assignment.id,
      actor,
      name,
      action: request.action,
      note: request.note,
      revision,
    });
    // Record the response while the reviewer still holds write authority.
    await updateReviewerAssignment(tx, assignment.id, {
      status,
      revision,
      reviewerUserId: user.id,
      ...responseAcceptanceUpdate(request.action, assignment.status),
      ...(request.action === "report_conflict" ? { conflict: request.note } : {}),
    });
    return { status: "ok", id: assignment.id } as const;
  });
};

export const participation = (assignment: ReviewerRecord["assignment"]) => ({
  status: assignment.status,
  accepted: assignment.acceptedAt !== null,
  submitted: assignment.assessmentId !== null,
  conflict: assignment.conflict,
});

const resumption = async (
  tx: Transaction,
  assignment: ReviewerRecord["assignment"],
  status: ReviewerStatus,
) => {
  const state = await readReviewState(tx, assignment.organizationId, assignment.caseId);
  const contactId = state?.reviews.requests.find(
    (item) => item.id === assignment.requestId,
  )?.contactId;
  const contact = contactId ? await readContact(tx, assignment.organizationId, contactId) : null;
  return resumptionProblem({
    status,
    submitted: assignment.assessmentId !== null,
    contactArchived: Boolean(contact?.archived),
    followUpOutstanding: Boolean(
      state?.reviews.requests.some(
        (value) =>
          value.id !== assignment.requestId &&
          value.contactId === contactId &&
          value.status === "outstanding",
      ),
    ),
  });
};

export const changeReviewerParticipation = async (
  tx: Transaction,
  {
    assignment,
    actor,
    name,
    action,
    status,
  }: {
    assignment: ReviewerRecord["assignment"];
    actor: Actor;
    name: string;
    action: ParticipationAction;
    status: ReviewerStatus;
  },
) => {
  const problem = await resumption(tx, assignment, status);
  if (problem === "conflict") {
    return { status: "conflict" } as const;
  }
  if (problem) {
    return { status: "invalid", error: problem } as const;
  }
  const revision = assignment.revision + 1;
  const membershipId =
    action === "reinstate"
      ? assignment.reviewerUserId
        ? await reviewerMembership(tx, assignment.organizationId, assignment.reviewerUserId)
        : await reviewerMembershipByEmail(tx, assignment.organizationId, assignment.email)
      : assignment.membershipId;
  if (!membershipId) {
    return { status: "invalid", error: "workspace_membership_required" } as const;
  }
  await updateReviewerAssignment(tx, assignment.id, {
    status,
    revision,
    ...(action === "reinstate" ? { membershipId } : {}),
    ...(action === "clear_conflict" ? { conflict: "" } : {}),
    ...(status === "invited" ? { acceptedAt: null, expiresAt: expires() } : {}),
  });
  if (!assignment.assessmentId) {
    await updateParticipatingRequest(tx, {
      caseId: assignment.caseId,
      requestId: assignment.requestId,
      status: status === "cancelled" ? "cancelled" : "outstanding",
      actor,
      name,
    });
  }
  return { status: "ok", revision } as const;
};
