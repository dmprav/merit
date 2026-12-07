import { eq, sql } from "drizzle-orm";

import { materialVersionSchema } from "@merit/applications/domain";
import { readCaseFundingContext } from "@merit/applications/scope";
import { encodeProvenanceColumns } from "@merit/auth/persistence";
import type { Transaction } from "@merit/db";
import type { Provenance } from "@merit/identity";
import { decodeMoney } from "@merit/money";

import type { Decision, DecisionInput } from "../../../domain/decision";
import { checkDecisionChange } from "../../../domain/decision-change";
import {
  decisionDataSchema,
  decodeCommitmentContext,
  decodeDecision,
} from "../../../domain/encoding";
import { encodeDecision } from "../../../domain/encoding";
import { readDecisionHead, readRoundCommitments } from "../projections";
import { committeeDecisionVersions } from "../schema";
import { recordDecisionVersionEvent } from "./audit-events";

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
    withdrawn: row.withdrawn,
    roundEnded: row.roundEnded,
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

type PreparedDecisionCase = { title: string; roundId: string };

/** Rejects a prepared write to a case whose round has ended or whose application is withdrawn. */
export const assertPreparedCaseOpen = (
  state: { roundEnded: boolean; withdrawn: boolean } | null | undefined,
) => {
  if (state?.roundEnded) {
    throw new Error("The prepared round has already ended.");
  }
  if (state?.withdrawn) {
    throw new Error("The prepared application was withdrawn.");
  }
};

/** Inserts a prepared version and the audit event a saved version writes, dated when recorded. */
const insertPreparedDecisionVersion = async (
  tx: Transaction,
  target: PreparedDecisionTarget,
  funding: PreparedDecisionCase,
  version: { revision: number; decision: Decision },
) => {
  const { decision } = version;
  const provenance = decision.recorder.provenance ?? null;
  await tx.insert(committeeDecisionVersions).values({
    caseId: target.caseId,
    revision: version.revision,
    ...decisionColumns(decision, { userId: target.actorUserId, provenance }),
  });
  await recordDecisionVersionEvent(tx, {
    organizationId: target.organizationId,
    actor: { userId: target.actorUserId, provenance },
    applicationId: target.caseId,
    title: funding.title,
    roundId: funding.roundId,
    revision: version.revision,
    decision,
    recordedAt: new Date(decision.recordedAt),
  });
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
  const row = await readDecisionState(tx, value.organizationId, value.caseId);
  if (!row) {
    throw new Error("Prepared decision case not found.");
  }
  assertPreparedCaseOpen(row);
  // A seeded decision obeys the rules a saved one does, such as no date after the recording.
  const { outcome, amount, conditions, reason, decidedBy, decisionDate } = decision;
  const checked = checkDecisionChange({
    current: null,
    input: { outcome, amount, conditions, reason, decidedBy, decisionDate },
    recordedAt: decision.recordedAt,
    recorder: decision.recorder,
    applicationVersion: decision.applicationVersion,
    application: row.application,
    round: { budget: row.round.budget, committed: row.round.totals.committed },
  });
  if (checked.status !== "ok") {
    throw new Error(`The demo decision was rejected: ${checked.status}`);
  }
  await insertPreparedDecisionVersion(tx, value, row, {
    revision: 1,
    decision: checked.decision,
  });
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
    amendment: DecisionInput;
    recorderName: string;
    recordedAt: Date;
  },
) => {
  const row = await readDecisionState(tx, value.organizationId, value.caseId);
  if (!row?.current) {
    throw new Error("The prepared decision to amend was not found.");
  }
  assertPreparedCaseOpen(row);
  const recordedAt = value.recordedAt.toISOString();
  const checked = checkDecisionChange({
    current: row.current,
    input: value.amendment,
    recordedAt,
    recorder: { userId: value.actorUserId, name: value.recorderName },
    applicationVersion: row.application.version,
    application: row.application,
    round: { budget: row.round.budget, committed: row.round.totals.committed },
  });
  if (checked.status !== "ok") {
    throw new Error(`The prepared decision amendment was rejected: ${checked.status}`);
  }
  await insertPreparedDecisionVersion(tx, value, row, {
    revision: row.decisionRevision + 1,
    decision: checked.decision,
  });
};
