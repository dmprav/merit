import { eq, sql } from "drizzle-orm";

import { materialVersionSchema } from "@merit/applications/domain";
import { readCaseFundingContext } from "@merit/applications/scope";
import { encodeProvenanceColumns } from "@merit/auth/persistence";
import type { Transaction } from "@merit/db";
import type { Provenance } from "@merit/identity";
import { decodeMoney } from "@merit/money";

import { recommendationAuditActions } from "../../../domain/audit-actions";
import {
  decodeBudgetContext,
  decodeRecommendation,
  encodeRecommendation,
  recommendationDataSchema,
} from "../../../domain/encoding";
import type { Recommendation } from "../../../domain/recommendation";
import { readCurrentRecommendationsMap, readRoundAllocations } from "../projections";
import { recommendationVersions } from "../schema";
import { recordRecommendationAuditEvent } from "./audit-events";

export const readRecommendationState = async (
  db: Transaction,
  organizationId: string,
  publicId: string,
) => {
  const row = await readCaseFundingContext(db, organizationId, publicId);
  if (!row) {
    return null;
  }

  const [recs, allocations] = await Promise.all([
    readCurrentRecommendationsMap(db, [publicId]),
    readRoundAllocations(db, organizationId, row.roundId),
  ]);
  const current = recs.get(publicId);

  return {
    recommendationVersion: current?.revision ?? 0,
    title: row.title,
    roundId: row.roundId,
    application: {
      version: materialVersionSchema.parse(row.applicationVersion),
      intakeStatus: row.intakeStatus,
      managerRecommendation:
        current === undefined ? null : decodeRecommendation(current.recommendation),
      requested: row.requested === null ? null : decodeMoney(row.requested),
    },
    round: decodeBudgetContext(row.roundBudget, allocations, row.withdrawnApplications),
  };
};

const recommendationColumns = (
  content: ReturnType<typeof recommendationDataSchema.parse>,
  provenance?: Provenance | null,
) => {
  const author = encodeProvenanceColumns(content.author?.provenance);
  const recorder = encodeProvenanceColumns(provenance);
  return {
    applicationVersion: content.recorded?.applicationVersion ?? null,
    recordedDate: content.recorded?.date ?? null,
    position: content.position,
    allocationMinorUnits: content.allocation.minorUnits,
    allocationCurrency: content.allocation.currency,
    reasoning: content.reasoning,
    authorUserId: content.author?.userId ?? null,
    authorName: content.author?.name ?? null,
    authorProvenanceInterface: author.interfaceValue,
    authorProvenanceClientId: author.clientId,
    provenanceInterface: recorder.interfaceValue,
    provenanceClientId: recorder.clientId,
  };
};

export const writeRecommendation = async (
  db: Transaction,
  input: {
    publicId: string;
    expectedRevision: number;
    actorUserId: string;
    provenance: Provenance;
    after: Recommendation;
  },
) => {
  const [head] = await db
    .select({ revision: sql<number>`coalesce(max(${recommendationVersions.revision}), 0)` })
    .from(recommendationVersions)
    .where(eq(recommendationVersions.caseId, input.publicId));
  if (!head || head.revision !== input.expectedRevision) {
    return false;
  }
  const content = recommendationDataSchema.parse(encodeRecommendation(input.after));
  await db.insert(recommendationVersions).values({
    caseId: input.publicId,
    revision: input.expectedRevision + 1,
    actorUserId: input.actorUserId,
    ...recommendationColumns(content, input.provenance),
  });
  return true;
};

/**
 * Inserts a trusted, authored recommendation and the audit event a saved one writes, dated when
 * it was recorded and credited to the example author.
 */
export const insertDemoRecommendation = async (
  db: Transaction,
  value: {
    organizationId: string;
    caseId: string;
    applicationVersion: number | null | undefined;
    content: unknown;
    actorUserId: string;
    recordedAt: Date;
  },
) => {
  const parsed = recommendationDataSchema.parse(value.content);
  const applicationVersion =
    value.applicationVersion ?? parsed.recorded?.applicationVersion ?? null;
  await db.insert(recommendationVersions).values({
    caseId: value.caseId,
    revision: 1,
    ...recommendationColumns(parsed),
    applicationVersion,
    actorUserId: value.actorUserId,
  });
  const funding = await readCaseFundingContext(db, value.organizationId, value.caseId);
  if (!funding) {
    throw new Error("Prepared recommendation case not found.");
  }
  await recordRecommendationAuditEvent(db, {
    organizationId: value.organizationId,
    actor: { userId: value.actorUserId, provenance: null },
    action: recommendationAuditActions.recorded,
    recordedAt: value.recordedAt,
    target: { type: "recommendation", id: value.caseId, revision: 1, name: funding.title },
    context: { roundId: funding.roundId, applicationId: value.caseId },
    details: { applicationVersion: parsed.recorded?.applicationVersion ?? null },
  });
};
