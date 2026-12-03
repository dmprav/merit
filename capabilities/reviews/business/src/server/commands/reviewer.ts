import { lockApplicationCase, readCaseWithdrawn } from "@merit/applications/locks";
import { actorProvenance, type Actor } from "@merit/auth";
import { lockContactProfile } from "@merit/contacts/locks";
import { readContact } from "@merit/contacts/scope";
import type { Database, Transaction } from "@merit/db";
import type { WorkspaceChangeObserver } from "@merit/organizations/domain";
import {
  assignmentScope,
  writeScoped,
  writeObservedWorkspace,
  writeWorkspace,
} from "@merit/organizations/transactions";

import {
  inviteReviewerSchema,
  manageReviewerSchema,
  reviewerActionSchema,
  saveReviewerDraftSchema,
  submitReviewerSchema,
  type ReviewerService,
} from "../../api/reviewer";
import { reviewAuditActions } from "../../domain/audit-actions";
import {
  decideInvitation,
  decideManagerAction,
  decideParticipation,
  decideReviewerWork,
  emptyReviewerDraft,
  isInvitationExpired,
  resumptionProblem,
  reviewerSubmission,
  type ParticipationAction,
  type ReviewerStatus,
} from "../../domain/reviewer";
import { prepareReviewChange, type ReviewState } from "../../domain/reviews";
import { recordReviewAuditEvent } from "../persistence/commands/audit-events";
import {
  type LockedReviewerAssignment,
  lockManagedReviewerAssignment,
  lockReviewerAssignment,
  reviewerReceipt,
  recordReviewerEvent,
  recordReviewerReceipt,
  queueReviewerInvitation,
  queueSubmissionMessage,
  retrySubmissionMessage,
  updateReviewerAssignment,
  writeReviewerDraft,
  updateParticipatingRequest,
  createReviewerAssignment,
  assignmentForRequest,
} from "../persistence/commands/reviewer";
import {
  readReviewState,
  readCaseReviews,
  reviewerAssessmentPlacement,
  recordReviewChange,
} from "../persistence/commands/reviews";
import {
  reviewerIdentityCurrent,
  reviewerOwns,
  permittedReviewerWork,
  readPrivateReviewerDraft,
  reviewerMembership,
  memberEmail,
  reviewerMembershipByEmail,
  type ReviewerRecord,
} from "../persistence/reviewer-records";

const expires = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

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
  input: Parameters<ReviewerService["invite"]>[1],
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

export const manageReviewer = async (
  db: Database,
  actor: Actor,
  input: Parameters<ReviewerService["manage"]>[1],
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

export const respondToReview = async (
  db: Database,
  actor: Actor,
  input: Parameters<ReviewerService["respond"]>[1],
) => {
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
    await updateReviewerAssignment(tx, assignment.id, {
      status,
      revision,
      reviewerUserId: user.id,
      ...(request.action === "accept" ? { acceptedAt: new Date() } : {}),
      ...(request.action === "report_conflict" ? { conflict: request.note } : {}),
    });
    const name = user.name ?? record.reviewer;
    if (status === "declined") {
      const { caseId, requestId } = assignment;
      await updateParticipatingRequest(tx, caseId, requestId, "cancelled", actor, name);
    }
    await recordReviewerReceipt(tx, { ...request, revision });
    await recordReviewerEvent(tx, {
      assignmentId: assignment.id,
      actor,
      name,
      action: request.action,
      note: request.note,
    });
    return { status: "ok", id: assignment.id } as const;
  });
};

/** The decision the reviewer read reports, from facts read inside the write's transaction. */
const currentReviewerWork = async (locked: LockedReviewerAssignment, userId: string) =>
  decideReviewerWork({
    permitted: await permittedReviewerWork(locked.tx, locked.assignmentId, userId),
    withdrawn: await readCaseWithdrawn(locked),
  });

export const saveReviewerDraft = async (
  db: Database,
  actor: Actor,
  input: Parameters<ReviewerService["saveDraft"]>[1],
): ReturnType<ReviewerService["saveDraft"]> => {
  const parsed = saveReviewerDraftSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "invalid", error: "invalid_input" };
  }
  const request = parsed.data;
  const scope = assignmentScope(actor.userId, request.assignmentId, request.workspaceSlug);
  return writeScoped(db, scope, async (tx) => {
    const access = await lockReviewerAssignment(tx, request.assignmentId, actor.userId);
    if (!access) {
      return { status: "not_found" };
    }
    const work = await currentReviewerWork(access.locked, actor.userId);
    if (!work.available) {
      return work.reason === "application_withdrawn"
        ? { status: "invalid", error: "application_withdrawn" }
        : { status: "not_found" };
    }
    const draft = await readPrivateReviewerDraft(tx, request.assignmentId);
    if (!draft) {
      return { status: "not_found" };
    }
    if (draft.lastCommandId === request.commandId) {
      return { status: "ok", value: { revision: draft.revision } };
    }
    if (access.locked.roundEnded) {
      return { status: "invalid", error: "round_ended" } as const;
    }
    if (draft.revision !== request.expectedDraftRevision) {
      return { status: "conflict" };
    }
    const revision = draft.revision + 1;
    await writeReviewerDraft(access.locked, {
      content: request.draft,
      revision,
      lastCommandId: request.commandId,
      updatedAt: new Date(),
    });
    return { status: "ok", value: { revision } };
  });
};

const submissionRecorder = (actor: Actor, name: string) => ({
  userId: actor.userId,
  name,
  recordedAt: new Date().toISOString(),
  provenance: actorProvenance(actor),
});

export const submitReviewerAssessment = async (
  db: Database,
  actor: Actor,
  input: Parameters<ReviewerService["submit"]>[1],
  onCommitted?: WorkspaceChangeObserver,
): ReturnType<ReviewerService["submit"]> => {
  const parsed = submitReviewerSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "invalid", error: "invalid_input" };
  }
  const request = parsed.data;
  return writeObservedWorkspace(db, actor, request, onCommitted, async (tx, changed) => {
    const access = await lockReviewerAssignment(tx, request.assignmentId, actor.userId);
    if (!access) {
      return { status: "not_found" };
    }
    const { user, record } = access;
    const work = await currentReviewerWork(access.locked, actor.userId);
    if (!work.available && work.reason === "action_unavailable") {
      return { status: "not_found" };
    }
    // A confirmed submission is replayed even if the application was withdrawn since.
    const receipt = await reviewerReceipt(tx, request.assignmentId, request.commandId);
    if (receipt) {
      return receipt.action === "submit"
        ? { status: "ok", value: { revision: receipt.resultRevision } }
        : { status: "conflict" };
    }
    if (access.locked.roundEnded) {
      return { status: "invalid", error: "round_ended" } as const;
    }
    if (!work.available) {
      return { status: "invalid", error: "application_withdrawn" };
    }
    const assignment = record.assignment;
    const draft = await readPrivateReviewerDraft(tx, assignment.id);
    if (!draft || draft.revision !== request.expectedDraftRevision) {
      return { status: "conflict" };
    }
    const content = reviewerSubmission(
      draft.content,
      { applicationVersion: record.applicationVersion, criteriaVersion: record.criteriaVersion },
      assignment.assessmentId !== null,
    );
    if (!content) {
      return { status: "invalid", error: "submission_incomplete" };
    }
    const reviews = await readCaseReviews(tx, assignment.caseId);
    const linkedRequest = reviews.requests.find((value) => value.id === assignment.requestId);
    if (!linkedRequest) {
      return { status: "not_found" };
    }
    const recorder = submissionRecorder(actor, user.name ?? record.reviewer);
    const recorded = await recordOwnAssessment(
      access.locked,
      record,
      reviews,
      linkedRequest,
      content,
      recorder,
      draft.content.note,
    );
    if (recorded.status !== "ok") {
      return recorded;
    }
    if (assignment.assessmentId === null) {
      changed(assignment.organizationId, record.organizationKind);
    }
    return completeReviewerSubmission(access.locked, {
      assignment,
      draft,
      content,
      commandId: request.commandId,
    });
  });
};

const participation = (assignment: ReviewerRecord["assignment"]) => ({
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

const changeReviewerParticipation = async (
  tx: Transaction,
  assignment: ReviewerRecord["assignment"],
  actor: Actor,
  name: string,
  action: ParticipationAction,
  status: ReviewerStatus,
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
    ...(action === "clear_conflict" ? { conflict: "", expiresAt: expires() } : {}),
    ...(status === "invited" ? { expiresAt: expires() } : {}),
  });
  if (!assignment.assessmentId) {
    await updateParticipatingRequest(
      tx,
      assignment.caseId,
      assignment.requestId,
      status === "cancelled" ? "cancelled" : "outstanding",
      actor,
      name,
    );
  }
  return { status: "ok", revision } as const;
};

const recordOwnAssessment = async (
  locked: LockedReviewerAssignment,
  record: ReviewerRecord,
  reviews: ReviewState,
  request: ReviewState["requests"][number],
  content: NonNullable<ReturnType<typeof reviewerSubmission>>,
  recorder: {
    userId: string;
    name: string;
    recordedAt: string;
    provenance: ReturnType<typeof actorProvenance>;
  },
  note: string,
) => {
  const { tx } = locked;
  const assignment = record.assignment;
  const assessmentId = assignment.assessmentId ?? assignment.id;
  const placement = assignment.assessmentId
    ? undefined
    : await reviewerAssessmentPlacement(tx, assignment.id);
  if (!assignment.assessmentId && !placement) {
    return { status: "not_found" } as const;
  }
  const result = prepareReviewChange(
    reviews,
    assignment.assessmentId
      ? {
          action: "edit",
          id: assignment.assessmentId,
          content,
          note: note.trim(),
        }
      : {
          action: "record",
          id: assignment.id,
          contactId: request.contactId,
          requestId: assignment.requestId,
          previousId: placement?.previous_id ?? null,
          content,
        },
    {
      contact: { id: request.contactId, name: record.reviewer, archived: false },
      applicationVersion: request.applicationVersion,
      availableVersions: [request.applicationVersion],
      criteriaVersion: request.criteriaVersion,
      criteriaHistory: [{ version: request.criteriaVersion, criteria: request.criteria }],
      latestAssessmentId: placement?.previous_id,
      recorder,
      authorUserId: recorder.userId,
    },
  );
  if (!result.ok) {
    return result.error === "reviewer_authored"
      ? ({ status: "forbidden" } as const)
      : ({ status: "invalid", error: result.error } as const);
  }
  const version =
    result.state.assessments.find((value) => value.id === assessmentId)?.versions.length ?? 1;
  await recordReviewChange(
    locked,
    reviews,
    result.state,
    placement && { assessmentId, position: placement.next_position },
  );
  await recordSubmissionEvent(tx, {
    record,
    recorder,
    content,
    note,
    recorded: { assessmentId, version },
  });
  return {
    status: "ok",
    assessmentId,
    version,
  } as const;
};

const applyManagerAction = async (
  tx: Transaction,
  assignment: ReviewerRecord["assignment"],
  actor: Actor,
  name: string,
  request: Parameters<ReviewerService["manage"]>[1],
) => {
  const decision = decideManagerAction(participation(assignment), request.action, request.note);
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
    return changeReviewerParticipation(
      tx,
      assignment,
      actor,
      name,
      request.action,
      decision.status,
    );
  }
  return { status: "ok", revision: assignment.revision } as const;
};

const completeReviewerSubmission = async (
  locked: LockedReviewerAssignment,
  {
    assignment,
    draft,
    content,
    commandId,
  }: {
    assignment: ReviewerRecord["assignment"];
    draft: NonNullable<Awaited<ReturnType<typeof readPrivateReviewerDraft>>>;
    content: NonNullable<ReturnType<typeof reviewerSubmission>>;
    commandId: string;
  },
): ReturnType<ReviewerService["submit"]> => {
  const revision = draft.revision + 1;
  const { tx } = locked;
  await writeReviewerDraft(locked, {
    revision,
    content: { ...draft.content, reasoning: content.reasoning, note: "" },
    lastCommandId: null,
    updatedAt: new Date(),
  });
  await updateReviewerAssignment(tx, assignment.id, {
    status: "submitted",
    assessmentId: assignment.assessmentId ?? assignment.id,
    revision: assignment.revision + 1,
  });
  await recordReviewerReceipt(tx, {
    assignmentId: assignment.id,
    commandId,
    action: "submit",
    revision,
  });
  await queueSubmissionMessage(tx, assignment, commandId);
  return { status: "ok", value: { revision } };
};

const recordSubmissionEvent = async (
  tx: Transaction,
  {
    record,
    recorded,
    recorder,
    content,
    note,
  }: {
    record: ReviewerRecord;
    recorded: { assessmentId: string; version: number };
    recorder: { userId: string; name: string; provenance: ReturnType<typeof actorProvenance> };
    content: NonNullable<ReturnType<typeof reviewerSubmission>>;
    note: string;
  },
) => {
  await recordReviewAuditEvent(tx, {
    organizationId: record.assignment.organizationId,
    actor: { userId: recorder.userId, name: recorder.name, provenance: recorder.provenance },
    action: record.assignment.assessmentId
      ? reviewAuditActions.assessmentAmended
      : reviewAuditActions.assessmentSubmitted,
    target: {
      type: "assessment",
      id: recorded.assessmentId,
      revision: recorded.version,
      name: record.title,
    },
    context: {
      roundId: record.criteriaRoundId,
      applicationId: record.assignment.caseId,
      assignmentId: record.assignment.id,
    },
    details: {
      note: note.trim(),
      requestId: record.assignment.requestId,
      authorUserId: recorder.userId,
      applicationVersion: content.applicationVersion,
      criteriaVersion: content.criteriaVersion,
    },
  });
};
