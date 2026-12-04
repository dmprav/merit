import { and, eq, sql } from "drizzle-orm";

import { materialVersionSchema } from "@merit/applications/domain";
import type { LockedApplicationCase } from "@merit/applications/locks";
import { applicationCases, materialVersions } from "@merit/applications/schema";
import { encodeProvenanceColumns } from "@merit/auth/persistence";
import type { Transaction } from "@merit/db";
import { fundingRoundSchema } from "@merit/rounds/domain";
import { readRoundCriteria } from "@merit/rounds/scope";

import { reviewStateSchema, type ReviewState } from "../../../domain/reviews";
import { readReviewsByCasesMap } from "../projections";
import {
  assessments,
  assessmentVersionObservations,
  assessmentVersions,
  reviewRequests,
  reviewStates,
} from "../schema";

type ReviewRecorder = ReviewState["requests"][number]["recorder"];

type ReviewClosure = ReviewState["requests"][number]["closedBy"];

const recorderValues = (recorder: ReviewRecorder) => {
  if (!recorder) {
    return {
      userId: null,
      name: null,
      recordedAt: null,
      provenanceInterface: null,
      provenanceClientId: null,
    };
  }
  const provenance = encodeProvenanceColumns(recorder.provenance);
  return {
    userId: recorder.userId,
    name: recorder.name,
    recordedAt: new Date(recorder.recordedAt),
    provenanceInterface: provenance.interfaceValue,
    provenanceClientId: provenance.clientId,
  };
};

const closureValues = (closedBy: ReviewClosure) => ({
  ...recorderValues(closedBy),
  cause: closedBy?.cause ?? null,
});

export const readCaseReviews = async (tx: Transaction, caseId: string) =>
  reviewStateSchema.parse((await readReviewsByCasesMap(tx, [caseId])).get(caseId));

export const reviewerAssessmentPlacement = async (tx: Transaction, assignmentId: string) => {
  const result = await tx.execute<{ previous_id: string | null; next_position: number }>(sql`
    SELECT previous_id, next_position FROM merit_reviewer_assessment_placement(${assignmentId})
  `);
  return result.rows[0];
};

export const readReviewState = async (
  db: Transaction,
  organizationId: string,
  publicId: string,
) => {
  const [row] = await db
    .select({
      publicId: applicationCases.id,
      title: materialVersions.title,
      organizationId: applicationCases.organizationId,
      roundId: applicationCases.roundId,
      applicationVersion: applicationCases.materialVersion,
    })
    .from(applicationCases)
    .innerJoin(
      materialVersions,
      and(
        eq(materialVersions.caseId, applicationCases.id),
        eq(materialVersions.version, applicationCases.materialVersion),
      ),
    )
    .where(
      and(eq(applicationCases.organizationId, organizationId), eq(applicationCases.id, publicId)),
    );
  if (!row) {
    return undefined;
  }

  return {
    ...row,
    applicationVersion: materialVersionSchema.parse(row.applicationVersion),
    reviews: await readCaseReviews(db, row.publicId),
  };
};

export const readReviewCriteria = async (
  db: Transaction,
  organizationId: string,
  roundId: string,
) => {
  const row = await readRoundCriteria(db, organizationId, roundId);
  return row
    ? fundingRoundSchema
        .pick({ criteria: true, criteriaVersion: true, criteriaHistory: true })
        .parse(row)
    : undefined;
};

export const readMaterialVersions = async (db: Transaction, publicId: string) => {
  const rows = await db
    .select({ version: materialVersions.version })
    .from(materialVersions)
    .where(eq(materialVersions.caseId, publicId));
  return rows.map((row) => materialVersionSchema.parse(row.version));
};

type ReviewOwner = {
  publicId: string;
  organizationId: string;
  roundId: string;
  reviews: ReviewState | null;
  placement?: { assessmentId: string; position: number };
};

const recordReviewRequests = async (
  db: Transaction,
  owner: ReviewOwner,
  requests: ReviewState["requests"],
) => {
  const previousRequests = new Map(
    (owner.reviews?.requests ?? []).map((request) => [request.id, request]),
  );
  for (const [position, request] of requests.entries()) {
    const previous = previousRequests.get(request.id);
    if (previous) {
      if (request.status !== previous.status) {
        const closed = closureValues(request.closedBy);
        await db
          .update(reviewRequests)
          .set({
            status: request.status,
            closedByUserId: closed.userId,
            closedByName: closed.name,
            closedByRecordedAt: closed.recordedAt,
            closedByProvenanceInterface: closed.provenanceInterface,
            closedByProvenanceClientId: closed.provenanceClientId,
            closedCause: closed.cause,
          })
          .where(and(eq(reviewRequests.caseId, owner.publicId), eq(reviewRequests.id, request.id)));
      }
    } else {
      const recorder = recorderValues(request.recorder);
      const closed = closureValues(request.closedBy);
      await db.insert(reviewRequests).values({
        organizationId: owner.organizationId,
        caseId: owner.publicId,
        id: request.id,
        contactId: request.contactId,
        reviewer: request.reviewer,
        applicationVersion: request.applicationVersion,
        criteriaRoundPublicId: owner.roundId,
        criteriaVersion: request.criteriaVersion,
        status: request.status,
        recorderUserId: recorder.userId,
        recorderName: recorder.name,
        recorderRecordedAt: recorder.recordedAt,
        recorderProvenanceInterface: recorder.provenanceInterface,
        recorderProvenanceClientId: recorder.provenanceClientId,
        closedByUserId: closed.userId,
        closedByName: closed.name,
        closedByRecordedAt: closed.recordedAt,
        closedByProvenanceInterface: closed.provenanceInterface,
        closedByProvenanceClientId: closed.provenanceClientId,
        closedCause: closed.cause,
        position,
      });
    }
  }
};

const appendAssessmentVersion = async (
  db: Transaction,
  owner: ReviewOwner,
  assessmentId: string,
  versionNumber: number,
  entry: ReviewState["assessments"][number]["versions"][number],
) => {
  const recorder = recorderValues(entry.recorder);
  await db.insert(assessmentVersions).values({
    organizationId: owner.organizationId,
    caseId: owner.publicId,
    assessmentId,
    version: versionNumber,
    applicationVersion: entry.content.applicationVersion,
    criteriaRoundPublicId: entry.content.criteriaVersion === null ? null : owner.roundId,
    criteriaVersion: entry.content.criteriaVersion,
    assessedOn: entry.content.date,
    position: entry.content.position,
    amountMinorUnits: entry.content.amount?.minorUnits ?? null,
    amountCurrency: entry.content.amount?.currency ?? null,
    reasoning: entry.content.reasoning,
    recorderUserId: recorder.userId,
    recorderName: recorder.name,
    recorderRecordedAt: recorder.recordedAt,
    recorderProvenanceInterface: recorder.provenanceInterface,
    recorderProvenanceClientId: recorder.provenanceClientId,
    note: entry.note,
  });
  if (entry.content.observations.length > 0) {
    await db.insert(assessmentVersionObservations).values(
      entry.content.observations.map((observation, obsIndex) => ({
        caseId: owner.publicId,
        assessmentId,
        version: versionNumber,
        position: obsIndex,
        criterionId: observation.criterionId,
        criterion: observation.criterion,
        text: observation.text,
      })),
    );
  }
};

const recordAssessments = async (
  db: Transaction,
  owner: ReviewOwner,
  records: ReviewState["assessments"],
) => {
  const previousAssessments = new Map(
    (owner.reviews?.assessments ?? []).map((assessment) => [assessment.id, assessment]),
  );
  for (const [position, assessment] of records.entries()) {
    const previous = previousAssessments.get(assessment.id);
    if (!previous) {
      await db.insert(assessments).values({
        organizationId: owner.organizationId,
        caseId: owner.publicId,
        id: assessment.id,
        contactId: assessment.contactId,
        reviewer: assessment.reviewer,
        requestId: assessment.requestId,
        previousId: assessment.previousId,
        authorUserId: assessment.authorUserId ?? null,
        position:
          owner.placement?.assessmentId === assessment.id ? owner.placement.position : position,
      });
    }
    const recordedVersions = previous?.versions.length ?? 0;
    for (const [index, entry] of assessment.versions.slice(recordedVersions).entries()) {
      const versionNumber = recordedVersions + index + 1;
      await appendAssessmentVersion(db, owner, assessment.id, versionNumber, entry);
    }
  }
};

export const recordReviewChange = (
  { tx, caseId, organizationId, roundId }: LockedApplicationCase,
  previous: ReviewState,
  state: ReviewState,
  placement?: ReviewOwner["placement"],
) =>
  writeReviewState(
    tx,
    { publicId: caseId, organizationId, roundId, reviews: previous, placement },
    state,
  );

/** Demo seeding writes the initial reviews alongside the newly inserted case. */
export const insertDemoReviews = (
  tx: Transaction,
  owner: Omit<ReviewOwner, "reviews">,
  state: ReviewState,
) => writeReviewState(tx, { ...owner, reviews: null }, state);

const writeReviewState = async (db: Transaction, owner: ReviewOwner, state: ReviewState) => {
  if (state.revision === owner.reviews?.revision) {
    return;
  }

  await recordReviewRequests(db, owner, state.requests);
  await recordAssessments(db, owner, state.assessments);
  await db
    .insert(reviewStates)
    .values({ caseId: owner.publicId, revision: state.revision })
    .onConflictDoUpdate({ target: reviewStates.caseId, set: { revision: state.revision } });
};
