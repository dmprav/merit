import { eq, sql } from "drizzle-orm";

import { materialVersionSchema } from "@merit/applications/domain";
import { readCaseFundingContext } from "@merit/applications/scope";
import { encodeProvenanceColumns } from "@merit/auth/persistence";
import type { Transaction } from "@merit/db";
import type { Provenance } from "@merit/identity";
import { decodeMoney } from "@merit/money";

import { parseDecision, type Decision } from "../../../domain/decision";
import {
  decisionDataSchema,
  decodeCommitmentContext,
  decodeDecision,
} from "../../../domain/encoding";
import { encodeDecision } from "../../../domain/encoding";
import { readDecisionHead, readRoundCommitments } from "../projections";
import { committeeDecisionVersions } from "../schema";

export const readDecisionState = async (
  db: Transaction,
  organizationId: string,
  publicId: string,
) => {
  const row = await readCaseFundingContext(db, organizationId, publicId);
  if (!row) {
    return null;
  }

  const [head, commitments] = await Promise.all([
    readDecisionHead(db, publicId),
    readRoundCommitments(db, organizationId, row.roundId),
  ]);

  return {
    decisionRevision: head?.revision ?? 0,
    title: row.title,
    roundId: row.roundId,
    application: {
      version: materialVersionSchema.parse(row.applicationVersion),
      intakeStatus: row.intakeStatus,
      requested: row.requested === null ? null : decodeMoney(row.requested),
    },
    current: head ? decodeDecision(head.decision) : null,
    round: decodeCommitmentContext(row.roundBudget, commitments, row.withdrawnApplications),
  };
};

const decisionColumns = (
  decision: Decision,
  recorder: { userId: string | null; provenance: Provenance | null },
) => {
  const content = decisionDataSchema.parse(encodeDecision(decision));
  const provenance = encodeProvenanceColumns(recorder.provenance);
  return {
    outcome: content.outcome,
    amountMinorUnits: content.amount.minorUnits,
    amountCurrency: content.amount.currency,
    conditions: content.conditions === "" ? null : content.conditions,
    reason: content.reason,
    decidedBy: content.decidedBy,
    decisionDate: content.decisionDate,
    changeExplanation: content.changeExplanation ?? null,
    recordedAt: new Date(content.recordedAt),
    applicationVersion: content.applicationVersion,
    actorUserId: recorder.userId,
    actorName: content.recorder.name,
    provenanceInterface: provenance.interfaceValue,
    provenanceClientId: provenance.clientId,
  };
};

/** Appends the next version when the case's head is still the revision the caller read. */
export const writeDecision = async (
  db: Transaction,
  input: {
    publicId: string;
    expectedRevision: number;
    recorder: { userId: string; provenance: Provenance };
    after: Decision;
  },
) => {
  const [head] = await db
    .select({ revision: sql<number>`coalesce(max(${committeeDecisionVersions.revision}), 0)` })
    .from(committeeDecisionVersions)
    .where(eq(committeeDecisionVersions.caseId, input.publicId));
  if (!head || head.revision !== input.expectedRevision) {
    return false;
  }
  await db.insert(committeeDecisionVersions).values({
    caseId: input.publicId,
    revision: input.expectedRevision + 1,
    ...decisionColumns(input.after, input.recorder),
  });
  return true;
};

/** Inserts a trusted, authored first decision; the example author stands in for the recorder. */
export const insertDemoDecision = async (
  db: Transaction,
  value: { caseId: string; content: unknown; actorUserId?: string },
) => {
  const decision = decodeDecision(decisionDataSchema.parse(value.content));
  // A seeded decision obeys the rules a saved one does, such as no date after the recording.
  const { outcome, amount, conditions, reason, decidedBy, decisionDate } = decision;
  const content = { outcome, amount, conditions, reason, decidedBy, decisionDate };
  if (!parseDecision(content, decision.recordedAt).ok) {
    throw new Error("The demo decision breaks the decision rules");
  }
  await db.insert(committeeDecisionVersions).values({
    caseId: value.caseId,
    revision: 1,
    ...decisionColumns(decision, {
      userId: value.actorUserId ?? null,
      provenance: decision.recorder.provenance ?? null,
    }),
  });
};
