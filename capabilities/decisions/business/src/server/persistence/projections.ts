import { and, desc, eq, inArray, sql, type SQLWrapper } from "drizzle-orm";

import { applicationCases } from "@merit/applications/schema";
import { activeCase } from "@merit/applications/scope";
import { decodeProvenanceColumns } from "@merit/auth/persistence";
import type { Database } from "@merit/db";

import { commitsFunding } from "../../domain/decision-outcome";
import type { DecisionStateData } from "../../domain/encoding";
import { committeeDecisionVersions, decisionConditionConfirmations } from "./schema";

type DecisionRow = typeof committeeDecisionVersions.$inferSelect;

const assembleDecisionRecord = (row: DecisionRow) => {
  const provenance = decodeProvenanceColumns(row.provenanceInterface, row.provenanceClientId);
  return {
    outcome: row.outcome,
    amount: { minorUnits: row.amountMinorUnits, currency: row.amountCurrency },
    conditions: row.conditions ?? "",
    reason: row.reason,
    decidedBy: row.decidedBy,
    decisionDate: row.decisionDate,
    ...(row.changeExplanation !== null ? { changeExplanation: row.changeExplanation } : {}),
    recorder: {
      ...(row.actorUserId !== null ? { userId: row.actorUserId } : {}),
      name: row.actorName,
      ...(provenance ? { provenance } : {}),
    },
    recordedAt: row.recordedAt.toISOString(),
    applicationVersion: row.applicationVersion,
  };
};

const decisionRows = (db: Database) =>
  db
    .select({
      decision: committeeDecisionVersions,
      confirmedAt: decisionConditionConfirmations.confirmedAt,
    })
    .from(committeeDecisionVersions)
    .leftJoin(
      decisionConditionConfirmations,
      and(
        eq(decisionConditionConfirmations.caseId, committeeDecisionVersions.caseId),
        eq(decisionConditionConfirmations.decisionRevision, committeeDecisionVersions.revision),
      ),
    );

const decisionVersion = ({
  decision,
  confirmedAt,
}: {
  decision: DecisionRow;
  confirmedAt: Date | null;
}) => ({
  revision: decision.revision,
  decision: assembleDecisionRecord(decision),
  ...(confirmedAt ? { conditionsConfirmedAt: confirmedAt.toISOString() } : {}),
});

/** Every version of each case's decision, newest first, with the case's current revision. */
export const readDecisionStatesMap = async (db: Database, caseIds: string[]) => {
  const uniqueIds = [...new Set(caseIds)];
  const result = new Map<string, DecisionStateData>();
  if (uniqueIds.length === 0) {
    return result;
  }
  const rows = await decisionRows(db)
    .where(inArray(committeeDecisionVersions.caseId, uniqueIds))
    .orderBy(committeeDecisionVersions.caseId, desc(committeeDecisionVersions.revision));
  for (const row of rows) {
    const state = result.get(row.decision.caseId) ?? {
      revision: row.decision.revision,
      versions: [],
    };
    state.versions.push(decisionVersion(row));
    result.set(row.decision.caseId, state);
  }
  return result;
};

/** The case's current version only; the save path never needs the history. */
export const readDecisionHead = async (db: Database, caseId: string) => {
  const [row] = await decisionRows(db)
    .where(eq(committeeDecisionVersions.caseId, caseId))
    .orderBy(desc(committeeDecisionVersions.revision))
    .limit(1);
  return row ? decisionVersion(row) : undefined;
};

export const readDecisionChange = async (db: Database, caseId: string, revision: number) => {
  const [version] = await decisionRows(db).where(
    and(
      eq(committeeDecisionVersions.caseId, caseId),
      eq(committeeDecisionVersions.revision, revision),
    ),
  );
  return version ? decisionVersion(version) : undefined;
};

/** Current commitments of the round's active cases. */
export const readRoundCommitments = async (
  db: Database,
  organizationId: string,
  roundId: string,
) => {
  const rows = await db
    .selectDistinctOn([committeeDecisionVersions.caseId], {
      minorUnits: committeeDecisionVersions.amountMinorUnits,
      currency: committeeDecisionVersions.amountCurrency,
      outcome: committeeDecisionVersions.outcome,
    })
    .from(committeeDecisionVersions)
    .innerJoin(applicationCases, eq(applicationCases.id, committeeDecisionVersions.caseId))
    .where(
      and(
        eq(applicationCases.organizationId, organizationId),
        eq(applicationCases.roundId, roundId),
        activeCase("application_cases"),
      ),
    )
    .orderBy(committeeDecisionVersions.caseId, desc(committeeDecisionVersions.revision));
  return rows
    .filter((row) => commitsFunding(row.outcome))
    .map((row) => ({ minorUnits: row.minorUnits, currency: row.currency }));
};

export const hasDecision = (caseId: string) => sql<boolean>`exists (
  select 1 from ${committeeDecisionVersions} where ${committeeDecisionVersions.caseId} = ${caseId}
)`;

export const decisionRevision = sql<number>`coalesce((select max(d.revision) from ${committeeDecisionVersions} d where d.case_id = ${applicationCases.id}), 0)`;

/** The amount check guarantees the latest decision commits zero unless it funds. */
export const decisionOverview = (db: Database, caseId: SQLWrapper) =>
  db
    .select({
      committedMinorUnits: committeeDecisionVersions.amountMinorUnits,
    })
    .from(committeeDecisionVersions)
    .where(eq(committeeDecisionVersions.caseId, caseId))
    .orderBy(desc(committeeDecisionVersions.revision))
    .limit(1)
    .as("decision_overview");

/** The latest decision's outcome as JSON, or null when none exists; for list rows. */
export const currentDecisionRecord = (caseId: SQLWrapper) => sql`(
  select jsonb_build_object('outcome', d.outcome) from ${committeeDecisionVersions} d
  where d.case_id = ${caseId} order by d.revision desc limit 1)`;
