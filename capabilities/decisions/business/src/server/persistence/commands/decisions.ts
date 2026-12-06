import { eq, sql } from "drizzle-orm";

import { materialVersionSchema } from "@merit/applications/domain";
import { readCaseFundingContext } from "@merit/applications/scope";
import { encodeProvenanceColumns } from "@merit/auth/persistence";
import type { Transaction } from "@merit/db";
import type { Provenance } from "@merit/identity";
import { decodeMoney } from "@merit/money";

import { decisionAuditAction } from "../../../domain/audit-actions";
import { previewCommitment, readyForFunding } from "../../../domain/commitment";
import { parseDecision, prepareDecision, type Decision } from "../../../domain/decision";
import { commitsFunding } from "../../../domain/decision-outcome";
import {
  decisionDataSchema,
  decodeCommitmentContext,
  decodeDecision,
} from "../../../domain/encoding";
import { encodeDecision } from "../../../domain/encoding";
import { readDecisionHead, readRoundCommitments } from "../projections";
import { committeeDecisionVersions } from "../schema";
import { recordDecisionAuditEvent } from "./audit-events";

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

type PreparedDecisionTarget = {
  organizationId: string;
  caseId: string;
  /** The user credited with recording the version and its audit event. */
  actorUserId: string;
};

/** A prepared version's audit event, the one a saved version writes, dated when it was recorded. */
const recordPreparedDecisionEvent = async (
  tx: Transaction,
  target: PreparedDecisionTarget,
  version: { revision: number; decision: Decision },
) => {
  const funding = await readCaseFundingContext(tx, target.organizationId, target.caseId);
  if (!funding) {
    throw new Error("Prepared decision case not found.");
  }
  const { decision } = version;
  await recordDecisionAuditEvent(tx, {
    organizationId: target.organizationId,
    actor: { userId: target.actorUserId, provenance: decision.recorder.provenance ?? null },
    action: decisionAuditAction(version.revision),
    recordedAt: new Date(decision.recordedAt),
    target: {
      type: "decision",
      id: target.caseId,
      revision: version.revision,
      name: funding.title,
    },
    context: { roundId: funding.roundId, applicationId: target.caseId },
    details: {
      outcome: decision.outcome,
      applicationVersion: decision.applicationVersion,
      ...(decision.changeExplanation === undefined ? {} : { reason: decision.changeExplanation }),
    },
  });
};

const insertPreparedDecisionVersion = async (
  tx: Transaction,
  target: PreparedDecisionTarget,
  version: { revision: number; decision: Decision },
) => {
  await tx.insert(committeeDecisionVersions).values({
    caseId: target.caseId,
    revision: version.revision,
    ...decisionColumns(version.decision, {
      userId: target.actorUserId,
      provenance: version.decision.recorder.provenance ?? null,
    }),
  });
  await recordPreparedDecisionEvent(tx, target, version);
};

/**
 * Inserts a trusted, authored first decision and the audit event recording it; the example
 * author stands in for the recorder.
 */
export const insertDemoDecision = async (
  tx: Transaction,
  value: PreparedDecisionTarget & { content: unknown },
) => {
  const decision = decodeDecision(decisionDataSchema.parse(value.content));
  // A seeded decision obeys the rules a saved one does, such as no date after the recording.
  const { outcome, amount, conditions, reason, decidedBy, decisionDate } = decision;
  const content = { outcome, amount, conditions, reason, decidedBy, decisionDate };
  if (!parseDecision(content, decision.recordedAt).ok) {
    throw new Error("The demo decision breaks the decision rules");
  }
  await insertPreparedDecisionVersion(tx, value, { revision: 1, decision });
};

/**
 * A dated amendment to a prepared decision, replayed through the rules a saved amendment meets:
 * the change needs its explanation, the application must be ready, and the round must still
 * cover the commitment. It appends the next version and writes the `decision.amended` event.
 */
export const amendPreparedDecision = async (
  tx: Transaction,
  value: PreparedDecisionTarget & {
    /** The amended content with its explanation; the recorder is credited with the version. */
    amendment: unknown;
    recorderName: string;
    recordedAt: Date;
  },
) => {
  const row = await readDecisionState(tx, value.organizationId, value.caseId);
  if (!row?.current) {
    throw new Error("The prepared decision to amend was not found.");
  }
  const recordedAt = value.recordedAt.toISOString();
  const prepared = prepareDecision(row.current, value.amendment, recordedAt);
  if (!prepared.ok || prepared.unchanged) {
    throw new Error("The prepared decision amendment was not applied.");
  }
  const { decision: next } = prepared;
  if (commitsFunding(next.outcome) && !readyForFunding(row.application)) {
    throw new Error("The prepared decision amendment commits funding to an unready application.");
  }
  const preview = previewCommitment(
    { budget: row.round.budget, committed: row.round.totals.committed },
    row.current,
    next,
  );
  if (!preview.ok) {
    throw new Error(`The prepared decision amendment was rejected: ${preview.error}`);
  }
  await insertPreparedDecisionVersion(tx, value, {
    revision: row.decisionRevision + 1,
    decision: {
      ...next,
      recorder: { userId: value.actorUserId, name: value.recorderName },
      recordedAt,
      applicationVersion: row.application.version,
    },
  });
};
