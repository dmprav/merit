import type { Transaction } from "@merit/db";

import type { encodeApplicationMaterial } from "../../../domain/encoding";
import { materialVersions, materialVersionAnswers, materialVersionEvidence } from "../schema";

type MaterialData = ReturnType<typeof encodeApplicationMaterial>;

const recordedSubmission = (submission: MaterialData["submission"]) => ({
  submissionVersion: submission?.version ?? null,
  applicantOrganization: submission?.organization ?? null,
  submittedOn: submission?.submittedOn ?? null,
  projectPeriod: submission?.projectPeriod ?? null,
  pdfs: submission?.pdfs ?? [],
});

export const insertMaterialVersionRows = async (
  db: Transaction,
  values: {
    caseId: string;
    material: MaterialData;
    changeKind: string;
    sourceKind: "recorded_external" | "fictional_example";
    reason?: string | null;
    recordedByUserId?: string;
    recordedAt?: Date;
  },
) => {
  const { material } = values;
  await db.insert(materialVersions).values({
    caseId: values.caseId,
    version: material.version,
    title: material.title,
    requestedMinorUnits: material.requested?.minorUnits ?? null,
    requestedCurrency: material.requested?.currency ?? null,
    ...recordedSubmission(material.submission),
    changeKind: values.changeKind,
    sourceKind: values.sourceKind,
    reason: values.reason ?? null,
    recordedByUserId: values.recordedByUserId,
    ...(values.recordedAt ? { recordedAt: values.recordedAt } : {}),
  });
  const answers = material.submission?.answers ?? [];
  if (answers.length > 0) {
    await db.insert(materialVersionAnswers).values(
      answers.map((answer, position) => ({
        caseId: values.caseId,
        materialVersion: material.version,
        position,
        questionId: answer.questionId,
        question: answer.question,
        response: answer.response,
      })),
    );
  }
  if (material.evidence.length > 0) {
    await db.insert(materialVersionEvidence).values(
      material.evidence.map((entry, position) => ({
        caseId: values.caseId,
        materialVersion: material.version,
        position,
        evidenceVersion: entry.version,
        passage: entry.passage,
      })),
    );
  }
};

export const insertDemoMaterialVersion = async (
  db: Transaction,
  values: {
    caseId: string;
    content: ReturnType<typeof encodeApplicationMaterial>;
    reason: string;
    recordedByUserId?: string;
    recordedAt: Date;
  },
) => {
  await insertMaterialVersionRows(db, {
    caseId: values.caseId,
    material: values.content,
    changeKind: "recorded",
    sourceKind: "fictional_example",
    reason: values.reason,
    recordedByUserId: values.recordedByUserId,
    recordedAt: values.recordedAt,
  });
};
