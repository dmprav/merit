import { lockApplicationCase } from "@merit/applications/locks";
import { lockContactProfile } from "@merit/contacts/locks";
import type { Database } from "@merit/db";
import { type Actor } from "@merit/identity";
import { writeWorkspace } from "@merit/organizations/transactions";

import { inviteReviewerSchema, type ManagerAssignmentService } from "../../api/reviewer";
import { decideInvitation, emptyReviewerDraft } from "../../domain/reviewer";
import {
  recordReviewerEvent,
  recordReviewerReceipt,
  queueReviewerInvitation,
  createReviewerAssignment,
  assignmentForRequest,
} from "../persistence/commands/reviewer";
import { readReviewState } from "../persistence/commands/reviews";
import { memberEmail, reviewerMembershipByEmail } from "../persistence/reviewer-records";

export const expires = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

const decideRequestInvitation = async (
  access: NonNullable<Awaited<ReturnType<typeof lockApplicationCase>>>,
  requestId: string,
) => {
  const { tx, organizationId, caseId, actor } = access;
  const row = await readReviewState(tx, organizationId, caseId);
  const review = row?.reviews.requests.find((value) => value.id === requestId);
  return decideInvitation({
    withdrawn: access.withdrawn,
    request: review,
    contact: review && (await lockContactProfile(tx, organizationId, review.contactId, "share")),
    managerEmail: await memberEmail(tx, organizationId, actor.userId),
  });
};

export const inviteReviewer = async (
  db: Database,
  actor: Actor,
  input: Parameters<ManagerAssignmentService["invite"]>[1],
) => {
  const parsed = inviteReviewerSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "invalid", error: "invalid_input" } as const;
  }
  const request = parsed.data;
  return writeWorkspace(db, actor.userId, request.workspaceSlug, async (tx) => {
    const access = await lockApplicationCase(tx, actor.userId, request);
    if (!access || access.organizationKind !== "standard") {
      return { status: "not_found" } as const;
    }
    const existing = await assignmentForRequest(tx, request.publicId, request.requestId);
    if (existing) {
      return existing.id === request.commandId && existing.dueDate === request.dueDate
        ? ({ status: "ok", id: existing.id } as const)
        : ({ status: "invalid", error: "invitation_exists" } as const);
    }
    if (access.roundEnded) {
      return { status: "invalid", error: "round_ended" } as const;
    }
    const invitation = await decideRequestInvitation(access, request.requestId);
    if (!invitation.ok) {
      return { status: "invalid", error: invitation.error } as const;
    }
    const { email, managerEmail } = invitation;
    const membershipId = await reviewerMembershipByEmail(tx, access.organizationId, email);
    if (!membershipId) {
      return { status: "invalid", error: "workspace_membership_required" } as const;
    }
    const id = request.commandId;
    const queued = await queueReviewerInvitation(
      tx,
      {
        organizationId: access.organizationId,
        assignmentId: id,
        commandId: id,
        managerUserId: actor.userId,
        email,
      },
      () =>
        createReviewerAssignment(
          tx,
          {
            id,
            caseId: request.publicId,
            organizationId: access.organizationId,
            requestId: request.requestId,
            email,
            membershipId,
            managerUserId: actor.userId,
            managerName: access.actor.name ?? managerEmail,
            managerEmail,
            dueDate: request.dueDate,
            expiresAt: expires(),
          },
          emptyReviewerDraft(),
        ),
    );
    if (!queued) {
      return { status: "limited" } as const;
    }
    await recordReviewerReceipt(tx, {
      assignmentId: id,
      commandId: id,
      action: "invite",
      revision: 0,
    });
    await recordReviewerEvent(tx, {
      assignmentId: id,
      actor,
      name: access.actor.name ?? managerEmail,
      action: "invite",
    });
    return { status: "ok", id } as const;
  });
};
