import { and, eq, sql, type AnyColumn } from "drizzle-orm";

import type { Transaction } from "@merit/db";
import { fundingRounds } from "@merit/rounds/schema";
import { toMoneyData } from "@merit/rounds/scope";

import { applicationCases, materialVersions } from "./schema";

export const requestedMoneyData = (
  minorUnits: string | null,
  currency: "EUR" | null,
): { minorUnits: string; currency: "EUR" } | null => {
  if (minorUnits === null || currency === null) {
    return null;
  }
  return { minorUnits, currency };
};

// The one SQL meaning of "withdrawn". Round totals, review progress, sibling allocations, and
// lists all use these fragments, so the business predicate (`isWithdrawn`) has one storage form.
const withdrawnColumn = (alias: string) => sql.raw(`${alias}.withdrawn_on`);

/** Whether the case is withdrawn, for queries that select from `application_cases` directly. */
export const caseWithdrawn = sql<boolean>`${applicationCases.withdrawnOn} is not null`;

/** Withdrawn applications leave round totals and review progress. `alias` names the case table. */
export const activeCase = (alias: string) => sql<boolean>`${withdrawnColumn(alias)} is null`;

const withdrawnCase = (alias: string) => sql<boolean>`${withdrawnColumn(alias)} is not null`;

/** The number of withdrawn applications in the selected round, disclosed beside its totals. */
export const roundWithdrawnCount = (round: { organizationId: AnyColumn; id: AnyColumn }) =>
  sql<number>`(select count(*)::integer from ${applicationCases} withdrawn
    where withdrawn.organization_id = ${round.organizationId} and withdrawn.round_id = ${round.id}
    and ${withdrawnCase("withdrawn")})`;

/** Match the recorded material version named by the application case. */
export const currentApplicationMaterialJoin = and(
  eq(materialVersions.caseId, applicationCases.id),
  eq(materialVersions.version, applicationCases.materialVersion),
);

/** Match the case's round within its workspace. */
export const applicationFundingRoundJoin = and(
  eq(fundingRounds.organizationId, applicationCases.organizationId),
  eq(fundingRounds.id, applicationCases.roundId),
);

/**
 * The application and round columns a funding save reads: title, material version, round budget,
 * and whether the application is withdrawn or its round has ended.
 */
export const readCaseFundingContext = async (
  tx: Transaction,
  organizationId: string,
  caseId: string,
) => {
  const [row] = await tx
    .select({
      title: materialVersions.title,
      requestedMinorUnits: materialVersions.requestedMinorUnits,
      requestedCurrency: materialVersions.requestedCurrency,
      applicationVersion: applicationCases.materialVersion,
      intakeStatus: applicationCases.intakeStatus,
      roundId: fundingRounds.id,
      withdrawn: caseWithdrawn,
      roundEndedAt: fundingRounds.endedAt,
      roundBudget: fundingRounds.budgetMinorUnits,
      roundCurrency: fundingRounds.currency,
      withdrawnApplications: roundWithdrawnCount(fundingRounds),
    })
    .from(applicationCases)
    .innerJoin(materialVersions, currentApplicationMaterialJoin)
    .innerJoin(fundingRounds, applicationFundingRoundJoin)
    .where(
      and(eq(applicationCases.organizationId, organizationId), eq(applicationCases.id, caseId)),
    );
  if (!row) {
    return null;
  }
  return {
    title: row.title,
    requested: requestedMoneyData(row.requestedMinorUnits, row.requestedCurrency),
    applicationVersion: row.applicationVersion,
    intakeStatus: row.intakeStatus,
    roundId: row.roundId,
    withdrawn: row.withdrawn,
    roundEnded: row.roundEndedAt !== null,
    roundBudget: toMoneyData(row.roundBudget, row.roundCurrency),
    withdrawnApplications: row.withdrawnApplications,
  };
};
