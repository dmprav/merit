import type { Database, Transaction } from "@merit/db";
import { type Actor } from "@merit/identity";
import { writeWorkspace } from "@merit/organizations/transactions";

import { manageReviewerSchema, type ManagerAssignmentService } from "../../api/reviewer";
import { decideManagerAction } from "../../domain/reviewer";
import {
  lockManagedReviewerAssignment,
  reviewerAcceptanceWasCleared,
  reviewerReceipt,
  recordReviewerEvent,
  recordReviewerReceipt,
  queueReviewerInvitation,
  retrySubmissionMessage,
  updateReviewerAssignment,
} from "../persistence/commands/reviewer";
import { type ReviewerRecord } from "../persistence/reviewer-records";
import { expires } from "./reviewer-invitations";
import { participation, changeReviewerParticipation } from "./reviewer-participation";

export { inviteReviewer } from "./reviewer-invitations";
export { respondToReview } from "./reviewer-participation";
export { saveReviewerDraft, submitReviewerAssessment } from "./reviewer-submission";

export const manageReviewer = async (
  db: Database,
  actor: Actor,
  input: Parameters<ManagerAssignmentService["manage"]>[1],
) => {
  const parsed = manageReviewerSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "invalid", error: "invalid_input" } as const;
  }
  const request = parsed.data;
  return writeWorkspace(db, actor.userId, request.workspaceSlug, async (tx) => {
    const locked = await lockManagedReviewerAssignment(tx, actor.userId, request);
    if (!locked) {
      return { status: "not_found" } as const;
    }
    const { record, actor: manager } = locked;
    const receipt = await reviewerReceipt(tx, request.assignmentId, request.commandId);
    if (receipt) {
      return receipt.action === request.action
        ? ({ status: "ok", id: request.assignmentId } as const)
        : ({ status: "conflict" } as const);
    }
    if (manager.roundEnded) {
      return { status: "invalid", error: "round_ended" } as const;
    }
    if (manager.withdrawn) {
      return { status: "invalid", error: "application_withdrawn" } as const;
    }
    const assignment = record.assignment;
    if (assignment.revision !== request.expectedRevision) {
      return { status: "conflict" } as const;
    }
    const managerName = manager.name ?? assignment.managerName;
    const changed = await applyManagerAction(tx, assignment, actor, managerName, request);
    if (changed.status !== "ok") {
      return changed;
    }
    await recordReviewerReceipt(tx, { ...request, revision: changed.revision });
    if (request.action !== "retry_notification") {
      await recordReviewerEvent(tx, {
        assignmentId: assignment.id,
        actor,
        name: managerName,
        action: request.action,
        note: request.note,
      });
    }
    return { status: "ok", id: assignment.id } as const;
  });
};

const applyManagerAction = async (
  tx: Transaction,
  assignment: ReviewerRecord["assignment"],
  actor: Actor,
  name: string,
  request: Parameters<ManagerAssignmentService["manage"]>[1],
) => {
  const current = participation(assignment);
  if (
    request.action === "reinstate" &&
    current.status === "cancelled" &&
    current.accepted &&
    !current.conflict
  ) {
    // Older conflict clearances left the acceptance timestamp on the assignment.
    current.accepted = !(await reviewerAcceptanceWasCleared(tx, assignment.id));
  }
  const decision = decideManagerAction(current, request.action, request.note);
  if (!decision.ok) {
    return { status: "invalid", error: decision.error } as const;
  }
  if (request.action === "resend") {
    const queued = await queueReviewerInvitation(
      tx,
      {
        organizationId: assignment.organizationId,
        assignmentId: assignment.id,
        commandId: request.commandId,
        email: assignment.email,
        managerUserId: actor.userId,
      },
      () =>
        updateReviewerAssignment(tx, assignment.id, {
          expiresAt: expires(),
        }),
    );
    if (!queued) {
      return { status: "limited" } as const;
    }
  } else if (request.action === "retry_notification") {
    await retrySubmissionMessage(tx, assignment.id);
  } else {
    return changeReviewerParticipation(tx, {
      assignment,
      actor,
      name,
      action: request.action,
      status: decision.status,
    });
  }
  return { status: "ok", revision: assignment.revision } as const;
};
