import { encodeApplicationMaterial } from "@merit/applications/api";
import { materialVersionSchema } from "@merit/applications/domain";
import { readAuditHistory } from "@merit/audit/server/read";
import type { Database } from "@merit/db";
import type { Actor } from "@merit/identity";
import { assignmentScope, readScoped, readWorkspace } from "@merit/organizations/transactions";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import { reviewerHistoryInput } from "../../api/reviewer";
import type {
  ReviewerDisclosure,
  ReviewerResult,
  ManagerAssignmentService,
  ReviewerParticipationService,
} from "../../api/reviewer";
import { compareReviewBasis, decideReviewerWork, reviewCriteriaSchema } from "../../domain";
import { readAssignmentPermissions } from "../persistence/reviewer-authority";
import {
  activeReviewer,
  reviewerIdentityCurrent,
  reviewerWorkspace,
  reviewerOwns,
  readReviewerRecord,
  listReviewerRecords,
  readAssignmentRecordsPage,
  listManagerReviewerRecords,
  readPrivateReviewerDraft,
  readReviewerEvidence,
  readReviewerPdfReference,
  readReviewerAssessment,
  type AssignmentPageRequest,
  type ReviewerRecord,
} from "../persistence/reviewer-records";

const reviewerSummary = (row: ReviewerRecord): ReviewerDisclosure => {
  const basisComparison: ReviewerDisclosure["basisComparison"] = row.evidenceAvailable
    ? compareReviewBasis(
        {
          applicationVersion: materialVersionSchema.parse(row.applicationVersion),
          criteriaVersion: criteriaVersionSchema.parse(row.criteriaVersion),
          criteria: reviewCriteriaSchema.parse(row.criteria),
        },
        {
          applicationVersion: materialVersionSchema.parse(row.currentVersion),
          criteriaVersion: criteriaVersionSchema.parse(row.currentCriteriaVersion),
          criteria: reviewCriteriaSchema.nullable().parse(row.currentCriteria),
        },
      )
    : { applicationVersion: "unknown", criteriaVersion: "unknown", criteriaContent: "unknown" };
  if (row.assignmentCriteriaChanged !== null && row.evidenceAvailable) {
    basisComparison.criteriaContent = row.assignmentCriteriaChanged ? "different" : "same";
  }
  return {
    endedAt: row.endedAt?.toISOString() ?? null,
    basisComparison,
    evidenceAvailable: row.evidenceAvailable,
    id: row.assignment.id,
    requestId: row.assignment.requestId,
    revision: row.assignment.revision,
    status: row.assignment.status,
    reviewer: row.reviewer,
    hasSubmitted: row.assignment.assessmentId !== null,
    email: row.assignment.email,
    applicationTitle: row.title,
    applicant: row.applicant,
    organization: row.organization,
    workspaceSlug: row.slug,
    dueDate: row.assignment.dueDate,
    managerName: row.assignment.managerName,
    managerEmail: row.assignment.managerEmail,
    applicationVersion: row.applicationVersion,
    criteriaVersion: row.criteriaVersion,
    materialChanged: basisComparison.applicationVersion === "different",
    criteriaChanged: basisComparison.criteriaContent === "different",
    conflict: row.assignment.conflict,
    delivery: row.delivery,
    notification: row.notification,
    expiresAt: row.assignment.expiresAt.toISOString(),
  };
};

const withReviewerList = <T>(
  db: Database,
  actor: Actor,
  workspaceSlug: string | undefined,
  read: (tx: Database) => Promise<T>,
): Promise<ReviewerResult<T>> =>
  readScoped(
    db,
    workspaceSlug === undefined
      ? { kind: "discovery", userId: actor.userId }
      : { kind: "workspace", userId: actor.userId, slug: workspaceSlug },
    async (tx) => {
      if (!(await activeReviewer(tx, actor.userId))) {
        return { status: "not_found" };
      }
      if (
        workspaceSlug !== undefined &&
        !(await reviewerWorkspace(tx, actor.userId, workspaceSlug))
      ) {
        return { status: "not_found" };
      }
      return {
        status: "ok",
        value: await read(tx),
      };
    },
  );

export const listReviewerAssignments = (
  db: Database,
  actor: Actor,
  workspaceSlug?: string,
): ReturnType<ReviewerParticipationService["list"]> =>
  withReviewerList(db, actor, workspaceSlug, async (tx) =>
    (await listReviewerRecords(tx, actor.userId, workspaceSlug)).map(reviewerSummary),
  );

export const listAssignmentPage = (db: Database, actor: Actor, input: AssignmentPageRequest) => {
  const read = async (tx: Database) => {
    const { rows, nextCursor } = await readAssignmentRecordsPage(tx, actor.userId, input);
    return { assignments: rows.map(reviewerSummary), nextCursor };
  };

  return "publicId" in input
    ? readWorkspace(db, actor.userId, input.workspaceSlug, async (tx) => ({
        status: "ok" as const,
        value: await read(tx),
      }))
    : withReviewerList(db, actor, input.workspaceSlug, read);
};

const authorizedReviewerRecord = async (
  db: Database,
  actor: Actor,
  id: string,
  workspaceSlug?: string,
) => {
  const record = await readReviewerRecord(db, id, actor.userId);
  if (
    !record ||
    (workspaceSlug !== undefined && record.slug !== workspaceSlug) ||
    !(await activeReviewer(db, actor.userId)) ||
    !reviewerOwns(record, actor.userId) ||
    !(await reviewerIdentityCurrent(db, id, actor.userId))
  ) {
    return null;
  }
  return record;
};

/** Recheck every assignment that supplied evidence without opening its draft or application. */
export const readAssignmentAuthority = (db: Database, actor: Actor, slug: string, ids: string[]) =>
  readWorkspace(db, actor.userId, slug, (tx) => readAssignmentPermissions(tx, actor.userId, ids));

export const readReviewerApplicationPdf = (
  db: Database,
  actor: Actor,
  input: { workspaceSlug: string; assignmentId: string; id: string },
) =>
  readWorkspace(db, actor.userId, input.workspaceSlug, async (tx) => {
    const record = await authorizedReviewerRecord(
      tx,
      actor,
      input.assignmentId,
      input.workspaceSlug,
    );
    if (!record?.evidenceAvailable) {
      return null;
    }
    return readReviewerPdfReference(tx, record, input.id);
  });

export const readReviewerAssignment = (
  db: Database,
  actor: Actor,
  id: string,
  workspaceSlug?: string,
): ReturnType<ReviewerParticipationService["read"]> =>
  readScoped(db, assignmentScope(actor.userId, id, workspaceSlug), async (tx) => {
    const record = await authorizedReviewerRecord(tx, actor, id, workspaceSlug);
    if (!record) {
      return { status: "not_found" };
    }
    const assignment = reviewerSummary(record);
    const work = decideReviewerWork({
      permitted: record.evidenceAvailable,
      roundEnded: Boolean(record.endedAt),
      withdrawn: record.withdrawn,
    });
    if (!record.evidenceAvailable) {
      return {
        status: "ok",
        value: {
          assignment,
          material: null,
          criteria: null,
          draft: null,
          assessment: null,
          work,
        },
      };
    }
    const evidence = await readReviewerEvidence(tx, record);
    const draft = await readPrivateReviewerDraft(tx, id);
    return {
      status: "ok",
      value: {
        assignment,
        material: encodeApplicationMaterial(evidence.material),
        criteria: evidence.criteria,
        draft: draft ? { revision: draft.revision, content: draft.content } : null,
        assessment: await readReviewerAssessment(tx, record),
        work,
      },
    };
  });

export const managerReviewerAssignments = (
  db: Database,
  actor: Actor,
  input: Parameters<ManagerAssignmentService["forApplication"]>[1],
): ReturnType<ManagerAssignmentService["forApplication"]> =>
  readWorkspace(db, actor.userId, input.workspaceSlug, async (tx) => ({
    status: "ok",
    value: (await listManagerReviewerRecords(tx, actor.userId, input)).map(reviewerSummary),
  }));

export const managerReviewerHistory = (
  db: Database,
  actor: Actor,
  input: Parameters<ManagerAssignmentService["history"]>[1],
): ReturnType<ManagerAssignmentService["history"]> =>
  readWorkspace(db, actor.userId, input.workspaceSlug, async (tx) => {
    const parsed = reviewerHistoryInput.safeParse(input);
    if (!parsed.success) {
      return { status: "invalid", error: "invalid_input" };
    }
    const request = parsed.data;
    const [record] = await listManagerReviewerRecords(tx, actor.userId, request);
    if (!record) {
      return { status: "not_found" };
    }
    const page = await readAuditHistory(tx, {
      ...request,
      organizationId: record.assignment.organizationId,
      targetTypes: ["review_assignment", "assessment"],
      assignmentId: request.assignmentId,
    });
    return {
      status: "ok",
      value: {
        ...page,
        entries: page.entries.map((event) => ({
          action: event.action,
          actor: event.actorName,
          at: event.recordedAt.toISOString(),
          note: typeof event.details.note === "string" ? event.details.note : "",
        })),
      },
    };
  });
