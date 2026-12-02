import { and, asc, desc, eq, gt, inArray, or, sql } from "drizzle-orm";

import { accessScope } from "@merit/access/scope";
import { decodeApplicationMaterial } from "@merit/applications/domain";
import { applicationCases, materialVersions } from "@merit/applications/schema";
import {
  caseWithdrawn,
  readMaterialVersionRecord,
  findCasePdfReference,
} from "@merit/applications/scope";
import { appUsers } from "@merit/auth/schema";
import type { Database } from "@merit/db";
import { pageOf } from "@merit/db/paging";
import { memberships, organizations } from "@merit/organizations/schema";
import {
  activeOrganization,
  authorizedWorkspaces,
  membershipScope,
} from "@merit/organizations/scope";
import { reviewCriteriaSchema } from "@merit/rounds/domain";
import { fundingRounds } from "@merit/rounds/schema";
import {
  criteriaVersionKey,
  readCriteriaByVersionsMap,
  type CriterionRecord,
} from "@merit/rounds/scope";

import { reviewerDraftSchema } from "../../domain/reviewer";
import { reviewStateSchema } from "../../domain/reviews";
import { readAssessmentRecord } from "./projections";
import {
  reviewAssignments,
  reviewerDraftObservations,
  reviewerDrafts,
  reviewerMessages,
} from "./reviewer-schema";
import { reviewRequests } from "./schema";

const latestMessageOrder = sql`${desc(reviewerMessages.createdAt)}, ${desc(reviewerMessages.id)}`;

export const latestReviewerMessage = async (
  db: Database,
  assignmentId: string,
  kind: "invitation" | "submission",
) =>
  (
    await db
      .select()
      .from(reviewerMessages)
      .where(and(eq(reviewerMessages.assignmentId, assignmentId), eq(reviewerMessages.kind, kind)))
      .orderBy(latestMessageOrder)
      .limit(1)
  )[0];

const selectReviewerRows = (db: Database, reviewerId?: string) =>
  db
    .select({
      assignment: reviewAssignments,
      evidenceAvailable:
        reviewerId === undefined
          ? sql<boolean>`true`
          : sql<boolean>`${inArray(reviewAssignments.id, permittedAssignments(db, reviewerId))}`,
      reviewer: reviewRequests.reviewer,
      applicationVersion: reviewRequests.applicationVersion,
      criteriaVersion: reviewRequests.criteriaVersion,
      criteriaRoundId: reviewRequests.criteriaRoundPublicId,
      title: sql<string>`coalesce(${materialVersions.title}, shell.title)`,
      assignmentCriteriaChanged: sql<boolean | null>`shell.criteria_changed`,
      applicant: sql<string>`coalesce(${materialVersions.applicantOrganization}, shell.applicant, '')`,
      currentVersion: applicationCases.materialVersion,
      withdrawn: caseWithdrawn,
      endedAt: fundingRounds.endedAt,
      currentCriteriaVersion: fundingRounds.criteriaVersion,
      organization: organizations.name,
      organizationKind: organizations.kind,
      slug: organizations.slug,
      delivery: sql<
        "pending" | "sent" | "failed"
      >`coalesce((select status from reviewer_messages where assignment_id = ${reviewAssignments.id} and kind = 'invitation' order by ${latestMessageOrder} limit 1), 'pending')`,
      notification: sql<
        "pending" | "sent" | "failed" | null
      >`(select status from reviewer_messages where assignment_id = ${reviewAssignments.id} and kind = 'submission' order by ${latestMessageOrder} limit 1)`,
    })
    .from(reviewAssignments)
    .innerJoin(organizations, eq(organizations.id, reviewAssignments.organizationId))
    .innerJoin(applicationCases, eq(applicationCases.id, reviewAssignments.caseId))
    .innerJoin(fundingRounds, eq(fundingRounds.id, applicationCases.roundId))
    .innerJoin(
      reviewRequests,
      and(
        eq(reviewRequests.caseId, reviewAssignments.caseId),
        eq(reviewRequests.id, reviewAssignments.requestId),
      ),
    )
    .leftJoin(
      materialVersions,
      and(
        eq(materialVersions.caseId, reviewAssignments.caseId),
        eq(materialVersions.version, reviewRequests.applicationVersion),
      ),
    )
    .leftJoin(
      sql`merit_assignment_summary() shell`,
      sql`shell.assignment_id = ${reviewAssignments.id}`,
    );

type RawReviewerRow = Awaited<ReturnType<typeof selectReviewerRows>>[number];

const attachCriteria = async (db: Database, rows: RawReviewerRow[]) => {
  if (rows.length === 0) {
    return [];
  }
  const pairs = rows
    .filter((row) => row.evidenceAvailable)
    .flatMap((row) => [
      { roundId: row.criteriaRoundId, version: row.criteriaVersion },
      { roundId: row.criteriaRoundId, version: row.currentCriteriaVersion },
    ]);
  const criteriaMap: Map<string, CriterionRecord[]> = await readCriteriaByVersionsMap(db, pairs);
  return rows.map((row) => ({
    ...row,
    criteria: criteriaMap.get(criteriaVersionKey(row.criteriaRoundId, row.criteriaVersion)) ?? [],
    currentCriteria:
      criteriaMap.get(criteriaVersionKey(row.criteriaRoundId, row.currentCriteriaVersion)) ?? null,
  }));
};

export const readReviewerRecord = async (db: Database, id: string, reviewerId?: string) =>
  (
    await attachCriteria(
      db,
      await selectReviewerRows(db, reviewerId).where(eq(reviewAssignments.id, id)),
    )
  )[0];

/** Delivery needs the message envelope and current acting authority, including on an activity retry. */
export const readDeliveryRecord = async (
  db: Database,
  assignmentId: string,
  userId: string,
  deliveryManagerUserId: string | null,
) => {
  if (deliveryManagerUserId !== null && deliveryManagerUserId !== userId) {
    return undefined;
  }
  const managers = authorizedWorkspaces(db, userId, "work_on_grants");
  const manager = inArray(
    reviewAssignments.organizationId,
    db.select({ id: managers.id }).from(managers),
  );
  const actor =
    deliveryManagerUserId === null
      ? or(
          and(eq(reviewAssignments.managerUserId, userId), manager),
          and(eq(reviewAssignments.reviewerUserId, userId), currentMembership),
        )
      : manager;
  return (
    await selectReviewerRows(db).where(and(eq(reviewAssignments.id, assignmentId), actor))
  )[0];
};

export type ReviewerRecord = NonNullable<Awaited<ReturnType<typeof readReviewerRecord>>>;

export const activeReviewer = async (db: Database, userId: string) =>
  (
    await db
      .select()
      .from(appUsers)
      .where(and(eq(appUsers.id, userId), eq(appUsers.active, true)))
  )[0];

/**
 * An unbound assignment belongs to whoever holds its membership, whose email was verified when
 * they accepted the workspace invitation; callers confirm that with `reviewerIdentityCurrent`.
 */
export const reviewerOwns = (record: ReviewerRecord, userId: string) =>
  record.assignment.reviewerUserId === null || record.assignment.reviewerUserId === userId;

/** The assignment's membership still belongs to its reviewer and may assess grants in its workspace. */
const currentMembership = sql<boolean>`EXISTS (SELECT 1 FROM ${memberships}
  INNER JOIN ${appUsers} ON ${appUsers.id} = ${memberships.userId}
  WHERE ${reviewAssignments.accessRevokedAt} IS NULL
    AND ${memberships.id} = ${reviewAssignments.membershipId}
    AND (${reviewAssignments.reviewerUserId} IS NULL OR ${memberships.userId} = ${reviewAssignments.reviewerUserId})
    AND ${membershipScope("assess_grants", reviewAssignments.organizationId)})`;

export const reviewerIdentityCurrent = async (db: Database, id: string, userId: string) =>
  Boolean(
    (
      await db
        .select({ id: reviewAssignments.id })
        .from(reviewAssignments)
        .innerJoin(organizations, eq(organizations.id, reviewAssignments.organizationId))
        .innerJoin(memberships, eq(memberships.id, reviewAssignments.membershipId))
        .where(
          and(
            eq(reviewAssignments.id, id),
            eq(memberships.userId, userId),
            currentMembership,
            activeOrganization,
          ),
        )
    )[0],
  );

const permittedAssignments = (db: Database, userId: string, assignmentId?: string) =>
  db
    .select({ id: reviewAssignments.id })
    .from(reviewAssignments)
    .innerJoin(organizations, eq(organizations.id, reviewAssignments.organizationId))
    .innerJoin(appUsers, eq(appUsers.id, userId))
    .innerJoin(
      memberships,
      and(eq(memberships.organizationId, organizations.id), eq(memberships.userId, userId)),
    )
    .where(
      and(
        assignmentId === undefined ? undefined : eq(reviewAssignments.id, assignmentId),
        activeOrganization,
        accessScope("work_on_review", {
          "subject.userId": appUsers.id,
          "subject.active": appUsers.active,
          "subject.organizationId": memberships.organizationId,
          "subject.role": memberships.role,
          "resource.organizationId": reviewAssignments.organizationId,
          "resource.reviewerUserId": reviewAssignments.reviewerUserId,
          "resource.reviewStatus": reviewAssignments.status,
          "resource.reviewMembershipCurrent": currentMembership,
        }),
      ),
    );

export const permittedReviewerWork = async (db: Database, assignmentId: string, userId: string) =>
  (await permittedAssignments(db, userId, assignmentId)).length > 0;

export const reviewerMembership = async (db: Database, organizationId: string, userId: string) =>
  (
    await db
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(appUsers, eq(appUsers.id, memberships.userId))
      .where(
        and(
          eq(memberships.organizationId, organizationId),
          eq(memberships.userId, userId),
          membershipScope("assess_grants", organizationId),
        ),
      )
  )[0]?.id ?? null;

export const reviewerMembershipByEmail = async (
  db: Database,
  organizationId: string,
  email: string,
) =>
  (
    await db
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(appUsers, eq(appUsers.id, memberships.userId))
      .where(
        and(
          eq(memberships.organizationId, organizationId),
          eq(memberships.email, email),
          membershipScope("assess_grants", organizationId),
        ),
      )
  )[0]?.id ?? null;

/** The member's invitation email, verified when they accepted it; demo memberships have none. */
export const memberEmail = async (db: Database, organizationId: string, userId: string) =>
  (
    await db
      .select({ email: memberships.email })
      .from(memberships)
      .where(and(eq(memberships.organizationId, organizationId), eq(memberships.userId, userId)))
  )[0]?.email ?? null;

export const reviewerWorkspace = async (db: Database, userId: string, slug: string) => {
  const workspace = authorizedWorkspaces(db, userId, "read_workspace", slug);
  return (await db.select({ id: workspace.id }).from(workspace))[0];
};

const selectReviewerList = (
  db: Database,
  userId: string,
  workspaceSlug?: string,
  after?: string,
) => {
  const workspace = authorizedWorkspaces(db, userId, "assess_grants", workspaceSlug);
  return selectReviewerRows(db, userId)
    .innerJoin(
      workspace,
      and(
        eq(workspace.id, reviewAssignments.organizationId),
        eq(workspace.membershipId, reviewAssignments.membershipId),
      ),
    )
    .where(
      and(
        after ? gt(reviewAssignments.id, after) : undefined,
        currentMembership,
        or(
          eq(reviewAssignments.reviewerUserId, userId),
          sql`${reviewAssignments.reviewerUserId} is null`,
        ),
      ),
    );
};

const selectManagerList = (
  db: Database,
  userId: string,
  input: { workspaceSlug: string; publicId: string; assignmentId?: string },
  after?: string,
) => {
  const workspace = authorizedWorkspaces(db, userId, "work_on_grants", input.workspaceSlug);
  return selectReviewerRows(db)
    .innerJoin(workspace, eq(workspace.id, reviewAssignments.organizationId))
    .where(
      and(
        eq(reviewAssignments.caseId, input.publicId),
        after ? gt(reviewAssignments.id, after) : undefined,
        input.assignmentId ? eq(reviewAssignments.id, input.assignmentId) : undefined,
      ),
    );
};

export const listReviewerRecords = async (db: Database, userId: string, workspaceSlug?: string) =>
  attachCriteria(
    db,
    await selectReviewerList(db, userId, workspaceSlug).orderBy(desc(reviewAssignments.createdAt)),
  );

export const listManagerReviewerRecords = async (
  db: Database,
  userId: string,
  input: { workspaceSlug: string; publicId: string; assignmentId?: string },
) =>
  attachCriteria(
    db,
    await selectManagerList(db, userId, input).orderBy(reviewAssignments.createdAt),
  );

export type AssignmentPageRequest = { after?: string; limit: number } & (
  | { workspaceSlug?: string }
  | { workspaceSlug: string; publicId: string }
);

/** Limit authorized assignments before loading their current and historical criteria. */
export const readAssignmentRecordsPage = async (
  db: Database,
  userId: string,
  input: AssignmentPageRequest,
) => {
  const query =
    "publicId" in input
      ? selectManagerList(db, userId, input, input.after)
      : selectReviewerList(db, userId, input.workspaceSlug, input.after);
  const rows = await query.orderBy(asc(reviewAssignments.id)).limit(input.limit + 1);
  const { entries, next } = pageOf(rows, input.limit, (row) => row.assignment.id);
  return { rows: await attachCriteria(db, entries), nextCursor: next };
};

export const readPrivateReviewerDraft = async (db: Database, id: string) => {
  const [[row], observationRows] = await Promise.all([
    db.select().from(reviewerDrafts).where(eq(reviewerDrafts.assignmentId, id)),
    db
      .select()
      .from(reviewerDraftObservations)
      .where(eq(reviewerDraftObservations.assignmentId, id))
      .orderBy(asc(reviewerDraftObservations.position)),
  ]);
  if (!row) {
    return undefined;
  }
  return {
    ...row,
    content: reviewerDraftSchema.parse({
      position: row.position,
      amount: row.amount,
      reasoning: row.reasoning,
      observations: observationRows.map((obs) => ({
        criterionId: obs.criterionId,
        criterion: obs.criterion,
        text: obs.text,
      })),
      note: row.note,
    }),
  };
};

export const readReviewerEvidence = async (db: Database, record: ReviewerRecord) => {
  const [materialRecord, criteriaMap] = await Promise.all([
    readMaterialVersionRecord(db, record.assignment.caseId, record.applicationVersion),
    readCriteriaByVersionsMap(db, [
      { roundId: record.criteriaRoundId, version: record.criteriaVersion },
    ]),
  ]);
  const criteria = criteriaMap.get(
    criteriaVersionKey(record.criteriaRoundId, record.criteriaVersion),
  );
  return {
    material: decodeApplicationMaterial(materialRecord?.content),
    criteria: criteria ? reviewCriteriaSchema.parse(criteria) : null,
  };
};

export const readReviewerPdfReference = async (
  db: Database,
  record: ReviewerRecord,
  id: string,
) => {
  const version = await readMaterialVersionRecord(
    db,
    record.assignment.caseId,
    record.applicationVersion,
  );
  return version?.content.submission?.pdfs?.some((pdf) => pdf.id === id)
    ? findCasePdfReference(db, record.assignment.caseId, id)
    : null;
};

export const readReviewerAssessment = async (db: Database, record: ReviewerRecord) => {
  if (!record.assignment.assessmentId) {
    return null;
  }
  const assessment = await readAssessmentRecord(
    db,
    record.assignment.caseId,
    record.assignment.assessmentId,
  );
  return assessment ? reviewStateSchema.shape.assessments.element.parse(assessment) : null;
};

type PendingReviewerMessage = {
  messageId: string;
  assignmentId: string;
  kind: "invitation" | "submission";
  /** The member whose access the delivery acts under: the manager for an invitation. */
  userId: string;
};

const noMessage = "00000000-0000-0000-0000-000000000000";

/**
 * Workers discover only identifiers: the newest unfinished message of each kind per assignment,
 * across workspaces, through a privileged function. Reading and sending a message always
 * opens a scoped transaction for the returned user and assignment.
 */
export const reviewerMessageActor = async (db: Database, messageId: string) => {
  const result = await db.execute<{ user_id: string | null }>(
    sql`SELECT merit_reviewer_message_actor(${messageId}) AS user_id`,
  );
  return result.rows[0]?.user_id;
};

export const listPendingReviewerMessages = async (
  db: Database,
  limit: number,
  after: string = noMessage,
) =>
  (
    await db.execute<PendingReviewerMessage>(
      sql`select * from merit_pending_reviewer_messages(${limit}, ${after})`,
    )
  ).rows;
