import { asc, eq } from "drizzle-orm";

import { decodeApplicationMaterial } from "@merit/applications/domain";
import { readMaterialVersionRecord, findCasePdfReference } from "@merit/applications/scope";
import type { Database } from "@merit/db";
import { reviewCriteriaSchema } from "@merit/rounds/domain";
import { criteriaVersionKey, readCriteriaByVersionsMap } from "@merit/rounds/scope";

import { reviewerDraftSchema } from "../../domain/reviewer";
import { reviewStateSchema } from "../../domain/reviews";
import { readAssessmentRecord } from "./projections";
import type { ReviewerRecord } from "./reviewer-records";
import { reviewerDraftObservations, reviewerDrafts } from "./reviewer-schema";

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
