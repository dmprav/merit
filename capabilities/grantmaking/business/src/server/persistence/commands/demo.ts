import { type encodeApplicationMaterial, type PdfSample } from "@merit/applications/domain";
import {
  insertIntakeApplication,
  insertDemoMaterialVersion,
  insertDemoApplicationPdf,
  deleteDemoApplications,
} from "@merit/applications/server/demo";
import type { Transaction } from "@merit/db";
import type { DecisionInput } from "@merit/decisions/domain";
import { amendPreparedDecision, insertDemoDecision } from "@merit/decisions/server/demo";
import { insertDemoRecommendation } from "@merit/recommendations/server/demo";
import { insertDemoReviews } from "@merit/reviews/server/demo";
import { deleteDemoRounds } from "@merit/rounds/server/demo";

import { type encodeApplication, decodeApplication } from "../../../domain/encoding";

/** The decision, then its amendment replayed through the decision rules. */
const insertPreparedDecisions = async (
  db: Transaction,
  target: { organizationId: string; caseId: string; actorUserId: string },
  versions: {
    decision: unknown;
    amendment?: { content: DecisionInput; recorderName: string; recordedAt: Date };
  },
) => {
  await insertDemoDecision(db, { ...target, content: versions.decision });
  if (versions.amendment) {
    await amendPreparedDecision(db, {
      ...target,
      amendment: versions.amendment.content,
      recorderName: versions.amendment.recorderName,
      recordedAt: versions.amendment.recordedAt,
    });
  }
};

const insertPreparedRecommendation = async (
  db: Transaction,
  value: Omit<Parameters<typeof insertDemoRecommendation>[1], "recordedAt"> & {
    recordedAt: Date | undefined;
  },
) => {
  if (!value.recordedAt) {
    throw new Error("A prepared recommendation needs the date it was recorded.");
  }
  await insertDemoRecommendation(db, { ...value, recordedAt: value.recordedAt });
};

export const insertExampleApplication = async (
  db: Transaction,
  value: Parameters<typeof insertIntakeApplication>[1] & {
    snapshot: ReturnType<typeof encodeApplication>;
    decision?: unknown;
    /** When the manager recorded the prepared recommendation. */
    recommendationRecordedAt?: Date;
    /** A later version of `decision`, replayed through the decision rules. */
    decisionAmendment?: {
      content: DecisionInput;
      recorderName: string;
      recordedAt: Date;
    };
    /** Attached sample PDFs; the snapshots' material already names them by `id`. */
    pdfs?: {
      id: string;
      sample: PdfSample;
      uploaderId: string;
      recordedAt: Date;
    }[];
    /** Credited with the recommendation and decision; `recordedByUserId` is credited with intake. */
    preparedByUserId: string;
    earlierMaterial?: {
      content: ReturnType<typeof encodeApplicationMaterial>;
      reason: string;
      recordedAt: Date;
    }[];
  },
) => {
  const application = decodeApplication(value.snapshot);
  const saved = await insertIntakeApplication(db, {
    ...value,
    source: { kind: "fictional_example" },
  });
  for (const material of value.earlierMaterial ?? []) {
    await insertDemoMaterialVersion(db, {
      caseId: saved.id,
      content: material.content,
      reason: material.reason,
      recordedByUserId: value.recordedByUserId,
      recordedAt: material.recordedAt,
    });
  }
  for (const pdf of value.pdfs ?? []) {
    await insertDemoApplicationPdf(db, {
      ...pdf,
      organizationId: value.organizationId,
      roundId: value.roundId,
      caseId: saved.id,
    });
  }
  await insertDemoReviews(
    db,
    {
      publicId: saved.id,
      organizationId: value.organizationId,
      roundId: value.roundId,
    },
    application.reviews,
  );
  if (application.managerRecommendation) {
    await insertPreparedRecommendation(db, {
      organizationId: value.organizationId,
      caseId: saved.id,
      content: value.snapshot.managerRecommendation,
      actorUserId: value.preparedByUserId,
      recordedAt: value.recommendationRecordedAt,
    });
  }
  if (value.decision !== undefined) {
    await insertPreparedDecisions(
      db,
      {
        organizationId: value.organizationId,
        caseId: saved.id,
        actorUserId: value.preparedByUserId,
      },
      { decision: value.decision, amendment: value.decisionAmendment },
    );
  }
  return saved;
};

export const deleteDemoFunding = async (db: Transaction, organizationId: string) => {
  await deleteDemoApplications(db, organizationId);
  await deleteDemoRounds(db, organizationId);
};
