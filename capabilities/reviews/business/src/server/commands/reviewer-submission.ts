import { readCaseWithdrawn } from "@merit/applications/locks";
import type { Database, Transaction } from "@merit/db";
import { actorProvenance, type Actor } from "@merit/identity";
import type { WorkspaceChangeObserver } from "@merit/organizations/domain";
import {
  assignmentScope,
  writeScoped,
  writeObservedWorkspace,
} from "@merit/organizations/transactions";

import {
  saveReviewerDraftSchema,
  submitReviewerSchema,
  type ReviewerParticipationService,
} from "../../api/reviewer";
import { reviewAuditActions } from "../../domain/audit-actions";
import { decideReviewerWork, reviewerSubmission } from "../../domain/reviewer";
import { prepareReviewChange, type ReviewState } from "../../domain/reviews";
import { recordReviewAuditEvent } from "../persistence/commands/audit-events";
import {
  type LockedReviewerAssignment,
  lockReviewerAssignment,
  reviewerReceipt,
  recordReviewerReceipt,
  queueSubmissionMessage,
  updateReviewerAssignment,
  writeReviewerDraft,
} from "../persistence/commands/reviewer";
import {
  readCaseReviews,
  reviewerAssessmentPlacement,
  recordReviewChange,
} from "../persistence/commands/reviews";
import {
  permittedReviewerWork,
  readPrivateReviewerDraft,
  type ReviewerRecord,
} from "../persistence/reviewer-records";

/** The decision the reviewer read reports, from facts read inside the write's transaction. */
const currentReviewerWork = async (locked: LockedReviewerAssignment, userId: string) =>
  decideReviewerWork({
    permitted: await permittedReviewerWork(locked.tx, locked.assignmentId, userId),
    withdrawn: await readCaseWithdrawn(locked),
  });

export const saveReviewerDraft = async (
  db: Database,
  actor: Actor,
  input: Parameters<ReviewerParticipationService["saveDraft"]>[1],
): ReturnType<ReviewerParticipationService["saveDraft"]> => {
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
  input: Parameters<ReviewerParticipationService["submit"]>[1],
  onCommitted?: WorkspaceChangeObserver,
): ReturnType<ReviewerParticipationService["submit"]> => {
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
    const recorded = await recordOwnAssessment(access.locked, {
      record,
      reviews,
      request: linkedRequest,
      content,
      recorder,
      note: draft.content.note,
    });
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

type OwnAssessment = {
  record: ReviewerRecord;
  reviews: ReviewState;
  request: ReviewState["requests"][number];
  content: NonNullable<ReturnType<typeof reviewerSubmission>>;
  recorder: ReturnType<typeof submissionRecorder>;
  note: string;
};

const recordOwnAssessment = async (
  locked: LockedReviewerAssignment,
  { record, reviews, request, content, recorder, note }: OwnAssessment,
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
): ReturnType<ReviewerParticipationService["submit"]> => {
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
