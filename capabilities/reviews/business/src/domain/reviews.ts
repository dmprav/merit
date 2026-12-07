import { z } from "zod";

import { type MaterialVersion } from "@merit/applications/domain";
import type { reviewCriteriaSchema, CriteriaVersion } from "@merit/rounds/domain";

import {
  reviewIdSchema,
  assessmentInputSchema,
  type recorderSchema,
  type ReviewState,
  type assessmentVersionSchema,
} from "./review-state";
import { reviewRevisionSchema } from "./versions";

export {
  assessmentPositionSchema,
  assessmentInputSchema,
  assessmentAmountEntrySchema,
  assessmentEntrySchema,
  reviewIdSchema,
  reviewStateSchema,
  type ReviewState,
  type AssessmentInput,
  emptyReviews,
} from "./review-state";

export { reviewCriteriaSchema } from "@merit/rounds/domain";

export const reviewChanges = {
  request: z.strictObject({
    action: z.literal("request"),
    id: reviewIdSchema,
    contactId: z.uuid(),
    replacesId: reviewIdSchema.nullable(),
  }),
  cancel: z.strictObject({ action: z.literal("cancel"), id: reviewIdSchema }),
  record: z.strictObject({
    action: z.literal("record"),
    id: reviewIdSchema,
    contactId: z.uuid(),
    requestId: reviewIdSchema.nullable(),
    previousId: reviewIdSchema.nullable(),
    content: assessmentInputSchema,
  }),
  edit: z.strictObject({
    action: z.literal("edit"),
    id: reviewIdSchema,
    expectedAssessmentVersion: z.number().int().positive().optional(),
    content: assessmentInputSchema,
    note: z.string().trim().max(2000),
  }),
};

export const reviewChangeSchema = z.discriminatedUnion("action", [
  reviewChanges.request,
  reviewChanges.cancel,
  reviewChanges.record,
  reviewChanges.edit,
]);

export type ReviewChange = z.infer<typeof reviewChangeSchema>;

export type ReviewChangeError =
  | "request_unavailable"
  | "contact_unavailable"
  | "already_requested"
  | "version_unavailable"
  | "criteria_unavailable"
  | "assessment_unavailable"
  | "reviewer_authored"
  | "follow_up_required"
  | "application_withdrawn";

export const isEligibleReviewer = (contact: { name: string; archived: boolean }) =>
  !contact.archived && Boolean(contact.name.trim());

type ReviewChangeContext = {
  contact?: { id: string; name: string; archived: boolean };
  applicationVersion: MaterialVersion;
  availableVersions: MaterialVersion[];
  criteriaVersion: CriteriaVersion;
  criteriaHistory: { version: CriteriaVersion; criteria: z.infer<typeof reviewCriteriaSchema> }[];
  recorder: z.infer<typeof recorderSchema>;
  authorUserId?: string;
  // Reviewer submission can read predecessor metadata independently of the private assessments.
  latestAssessmentId?: string | null;
};

type ReviewUpdate = { ok: true; changed: boolean } | { ok: false; error: ReviewChangeError };

const invalid = (error: ReviewChangeError) => ({ ok: false, error }) as const;

const requestReview = (
  state: ReviewState,
  change: Extract<ReviewChange, { action: "request" }>,
  context: ReviewChangeContext,
): ReviewUpdate => {
  const contact = context.contact;
  if (!contact || !isEligibleReviewer(contact)) {
    return invalid("contact_unavailable");
  }
  if (state.requests.some((value) => value.id === change.id)) {
    return { ok: true, changed: false } as const;
  }
  if (
    state.requests.some(
      (value) =>
        value.contactId === contact.id &&
        value.status === "outstanding" &&
        value.id !== change.replacesId,
    )
  ) {
    return invalid("already_requested");
  }

  if (change.replacesId) {
    const previous = state.requests.find((value) => value.id === change.replacesId);
    if (!previous || previous.status !== "outstanding") {
      return invalid("request_unavailable");
    }
    previous.status = "cancelled";
    previous.closedBy = context.recorder;
  }

  const criteriaEntry = context.criteriaHistory.find(
    (value) => value.version === context.criteriaVersion,
  );
  if (!criteriaEntry) {
    return invalid("criteria_unavailable");
  }

  state.requests.push({
    id: change.id,
    contactId: contact.id,
    reviewer: contact.name,
    applicationVersion: context.applicationVersion,
    criteriaVersion: context.criteriaVersion,
    criteria: criteriaEntry.criteria,
    status: "outstanding",
    recorder: context.recorder,
    closedBy: null,
  });
  return { ok: true, changed: true };
};

const editAssessment = (
  state: ReviewState,
  change: Extract<ReviewChange, { action: "edit" }>,
  context: ReviewChangeContext,
  version: z.infer<typeof assessmentVersionSchema>,
): ReviewUpdate => {
  const assessment = state.assessments.find((value) => value.id === change.id);
  if (!assessment) {
    return invalid("assessment_unavailable");
  }
  if (
    assessment.authorUserId
      ? assessment.authorUserId !== context.authorUserId
      : context.authorUserId !== undefined
  ) {
    return invalid("reviewer_authored");
  }

  const last = assessment.versions.at(-1);
  if (last && JSON.stringify(last.content) === JSON.stringify(version.content) && !change.note) {
    return { ok: true, changed: false } as const;
  }

  assessment.versions.push(version);
  return { ok: true, changed: true };
};

const recordAssessment = (
  state: ReviewState,
  change: Extract<ReviewChange, { action: "record" }>,
  context: ReviewChangeContext,
  version: z.infer<typeof assessmentVersionSchema>,
): ReviewUpdate => {
  const assessment = state.assessments.find((value) => value.id === change.id);
  const contact = context.contact;
  if (!contact || !isEligibleReviewer(contact)) {
    return invalid("contact_unavailable");
  }
  if (assessment) {
    return { ok: true, changed: false } as const;
  }

  const previous = state.assessments.find((value) => value.id === change.previousId);
  const latestId =
    context.latestAssessmentId === undefined
      ? (state.assessments.filter((value) => value.contactId === contact.id).at(-1)?.id ?? null)
      : context.latestAssessmentId;
  if (latestId !== change.previousId || (previous && previous.contactId !== contact.id)) {
    return invalid("follow_up_required");
  }
  if (previous?.authorUserId && previous.authorUserId !== context.authorUserId) {
    return invalid("reviewer_authored");
  }

  if (change.requestId) {
    const linked = state.requests.find((value) => value.id === change.requestId);
    if (!linked || linked.contactId !== contact.id || linked.status !== "outstanding") {
      return invalid("request_unavailable");
    }
    linked.status = "received";
    linked.closedBy = context.recorder;
  }

  state.assessments.push({
    id: change.id,
    contactId: contact.id,
    reviewer: contact.name,
    requestId: change.requestId,
    previousId: change.previousId,
    ...(context.authorUserId ? { authorUserId: context.authorUserId } : {}),
    versions: [version],
  });
  return { ok: true, changed: true };
};

const applyReviewChange = (
  state: ReviewState,
  change: ReviewChange,
  context: ReviewChangeContext,
): ReviewUpdate => {
  if (change.action === "cancel") {
    const request = state.requests.find((value) => value.id === change.id);
    if (!request || request.status !== "outstanding") {
      return invalid("request_unavailable");
    }
    request.status = "cancelled";
    request.closedBy = context.recorder;
    return { ok: true, changed: true };
  }
  if (change.action === "request") {
    return requestReview(state, change, context);
  }

  const content = change.content;
  if (
    content.applicationVersion !== null &&
    !context.availableVersions.includes(content.applicationVersion)
  ) {
    return invalid("version_unavailable");
  }

  const basis = context.criteriaHistory.find((value) => value.version === content.criteriaVersion);
  if (content.criteriaVersion !== null && !basis) {
    return invalid("criteria_unavailable");
  }

  const knownCriteria = new Set(
    context.criteriaHistory.flatMap((entry) => entry.criteria.map((criterion) => criterion.id)),
  );
  if (
    content.observations.some(
      (observation) => observation.criterionId && !knownCriteria.has(observation.criterionId),
    )
  ) {
    return invalid("criteria_unavailable");
  }

  const version = {
    content,
    criteria: basis?.criteria ?? null,
    recorder: context.recorder,
    note: change.action === "edit" ? change.note : "",
  };
  return change.action === "edit"
    ? editAssessment(state, change, context, version)
    : recordAssessment(state, change, context, version);
};

export const prepareReviewChange = (
  source: ReviewState,
  change: ReviewChange,
  context: ReviewChangeContext,
) => {
  const state = structuredClone(source);
  const result = applyReviewChange(state, change, context);
  if (!result.ok) {
    return result;
  }
  if (!result.changed) {
    return { ok: true, state: source } as const;
  }

  state.revision = reviewRevisionSchema.parse(state.revision + 1);
  return { ok: true, state } as const;
};

const hasRequestConflict = (
  state: ReviewState,
  change: Extract<ReviewChange, { action: "request" }>,
  staleRevision: boolean,
) => {
  if (!staleRevision) {
    return false;
  }
  const replaced = change.replacesId
    ? state.requests.find((value) => value.id === change.replacesId)
    : undefined;
  if (replaced && replaced.status !== "outstanding") {
    return true;
  }
  return state.requests.some(
    (value) =>
      value.contactId === change.contactId &&
      value.status === "outstanding" &&
      value.id !== change.replacesId,
  );
};

const hasRecordConflict = (
  state: ReviewState,
  change: Extract<ReviewChange, { action: "record" }>,
) => {
  if (change.requestId) {
    const request = state.requests.find((value) => value.id === change.requestId);
    if (request && request.status !== "outstanding") {
      return true;
    }
  }
  const latest = state.assessments.filter((value) => value.contactId === change.contactId).at(-1);
  return (latest?.id ?? null) !== change.previousId;
};

/** Target-scoped concurrency check: avoids false conflicts across independent reviewers. */
export const hasReviewConflict = (
  state: ReviewState,
  request: {
    expectedRevision: ReviewState["revision"];
    expectedApplicationVersion: MaterialVersion;
    expectedCriteriaVersion: CriteriaVersion;
    change: ReviewChange;
  },
  current: {
    applicationVersion: MaterialVersion;
    criteriaVersion: CriteriaVersion;
  },
) => {
  if (request.expectedRevision > state.revision) {
    return true;
  }
  const staleRevision = request.expectedRevision < state.revision;
  const { change } = request;
  switch (change.action) {
    case "request":
      return (
        current.applicationVersion !== request.expectedApplicationVersion ||
        current.criteriaVersion !== request.expectedCriteriaVersion ||
        hasRequestConflict(state, change, staleRevision)
      );
    case "cancel": {
      if (!staleRevision) {
        return false;
      }
      const target = state.requests.find((value) => value.id === change.id);
      return Boolean(target && target.status !== "outstanding");
    }
    case "record":
      return staleRevision && hasRecordConflict(state, change);
    case "edit": {
      if (change.expectedAssessmentVersion === undefined) {
        return staleRevision;
      }
      const target = state.assessments.find((value) => value.id === change.id);
      return Boolean(target && target.versions.length !== change.expectedAssessmentVersion);
    }
  }
};
