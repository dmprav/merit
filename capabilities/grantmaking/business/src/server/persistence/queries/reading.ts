import { and, eq, gt, isNull, isNotNull, or, sql } from "drizzle-orm";

import { applicationCases, materialDrafts, materialVersions } from "@merit/applications/schema";
import { caseWithdrawn, requestedMoneyData } from "@merit/applications/scope";
import type { Database } from "@merit/db";
import { decisionRevision, readDecisionStatesMap } from "@merit/decisions/scope";
import { authorizedWorkspaces } from "@merit/organizations/scope";
import { recommendationRevision } from "@merit/recommendations/scope";
import { assessments, reviewRequests } from "@merit/reviews/schema";
import { reviewRevision } from "@merit/reviews/scope";
import { fundingRounds } from "@merit/rounds/schema";
import { managerNeedsReassignment, toMoneyData } from "@merit/rounds/scope";

import { withRequestedDisplay } from "./requested-money";
import { roundFinancialTotals } from "./round-totals";

export {
  contentFingerprint,
  readRoundContent,
  readAuthorizedApplicationCase,
  readApplicationContent,
} from "./content";
export { readApplicationHistorySummaries, readReviewSummaries } from "./history";

const roundFields = {
  roundId: fundingRounds.id,
  title: fundingRounds.title,
  endedAt: fundingRounds.endedAt,
  preparationRevision: fundingRounds.revision,
  criteriaVersion: fundingRounds.criteriaVersion,
  budgetMinorUnits: fundingRounds.budgetMinorUnits,
  currency: fundingRounds.currency,
  applicationCount: sql<number>`(select count(*)::integer from ${applicationCases} a where a.organization_id = ${fundingRounds.organizationId} and a.round_id = ${fundingRounds.id})`,
};

const applicationFields = {
  applicationId: applicationCases.id,
  roundId: fundingRounds.id,
  title: materialVersions.title,
  applicationVersion: applicationCases.materialVersion,
  intakeRevision: applicationCases.revision,
  reviewRevision,
  recommendationRevision,
  decisionRevision,
  intakeStatus: applicationCases.intakeStatus,
  withdrawn: caseWithdrawn,
  requestedMinorUnits: materialVersions.requestedMinorUnits,
  requestedCurrency: materialVersions.requestedCurrency,
  contactId: applicationCases.contactId,
  hasWorkingRevision: sql<boolean>`exists(select 1 from ${materialDrafts} where ${materialDrafts.caseId} = ${applicationCases.id})`,
};

const withRoundBudget = <
  T extends { budgetMinorUnits: string | null; currency: "EUR"; endedAt: Date | null },
>({
  budgetMinorUnits,
  endedAt,
  currency,
  ...rest
}: T) => ({
  ...rest,
  ...(endedAt ? { endedAt: endedAt.toISOString() } : {}),
  budget: toMoneyData(budgetMinorUnits, currency),
});

const withRequestedMoney = <
  T extends { requestedMinorUnits: string | null; requestedCurrency: "EUR" | null },
>({
  requestedMinorUnits,
  requestedCurrency,
  ...rest
}: T) => ({
  ...rest,
  requested: requestedMoneyData(requestedMinorUnits, requestedCurrency),
});

export const readGrantWorkspaceAccess = async (db: Database, actor: string, slug: string) => {
  const workspace = authorizedWorkspaces(db, actor, "read_workspace", slug);
  const [row] = await db
    .select({ organizationId: workspace.id, allowed: workspace.canWorkOnGrants })
    .from(workspace);
  return row;
};

export const readRoundSummaries = async (
  db: Database,
  actor: string,
  input: {
    workspaceSlug: string;
    after?: string;
    limit: number;
    lifecycle?: "in_progress" | "ended";
  },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const rows = await db
    .select(roundFields)
    .from(fundingRounds)
    .innerJoin(workspace, eq(workspace.id, fundingRounds.organizationId))
    .where(
      and(
        input.after ? gt(fundingRounds.id, input.after) : undefined,
        input.lifecycle === "in_progress" ? isNull(fundingRounds.endedAt) : undefined,
        input.lifecycle === "ended" ? isNotNull(fundingRounds.endedAt) : undefined,
      ),
    )
    .orderBy(fundingRounds.id)
    .limit(input.limit + 1);
  return rows.map(withRoundBudget);
};

export const readRoundIdentity = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; roundId: string },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const [row] = await db
    .select({ roundId: fundingRounds.id, organizationId: workspace.id })
    .from(fundingRounds)
    .innerJoin(workspace, eq(workspace.id, fundingRounds.organizationId))
    .where(eq(fundingRounds.id, input.roundId));
  return row;
};

export const readApplicationIdentity = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; applicationId: string },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const [row] = await db
    .select({ applicationId: applicationCases.id, organizationId: workspace.id })
    .from(applicationCases)
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(eq(applicationCases.id, input.applicationId));
  return row;
};

export const readRoundOverview = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; roundId: string },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const totals = roundFinancialTotals(db);
  const [row] = await db
    .select({
      ...roundFields,
      managerUserId: fundingRounds.managerUserId,
      managerNeedsReassignment,
      applicationCount: totals.applicationCount,
      requested: totals.requested,
      unknownRequests: totals.unknownRequests,
      withdrawnApplications: totals.withdrawnApplications,
      proposed: totals.proposed,
      committed: totals.committed,
    })
    .from(fundingRounds)
    .innerJoin(workspace, eq(workspace.id, fundingRounds.organizationId))
    .crossJoinLateral(totals)
    .where(eq(fundingRounds.id, input.roundId));
  return row ? withRoundBudget(row) : undefined;
};

export const readApplicationSummaries = async (
  db: Database,
  actor: string,
  input: {
    workspaceSlug: string;
    roundId?: string;
    contactId?: string;
    after?: string;
    limit: number;
  },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const relationships = input.contactId
    ? {
        applicantContact: sql<boolean>`coalesce(${applicationCases.contactId} = ${input.contactId}, false)`,
        reviewRequested: sql<boolean>`exists(select 1 from ${reviewRequests} where ${reviewRequests.caseId} = ${applicationCases.id} and ${reviewRequests.contactId} = ${input.contactId})`,
        assessmentRecorded: sql<boolean>`exists(select 1 from ${assessments} where ${assessments.caseId} = ${applicationCases.id} and ${assessments.contactId} = ${input.contactId})`,
      }
    : undefined;
  const rows = await db
    .select({
      ...applicationFields,
      ...(relationships ? { roundTitle: fundingRounds.title, ...relationships } : {}),
    })
    .from(applicationCases)
    .innerJoin(
      materialVersions,
      and(
        eq(materialVersions.caseId, applicationCases.id),
        eq(materialVersions.version, applicationCases.materialVersion),
      ),
    )
    .innerJoin(
      fundingRounds,
      and(
        eq(fundingRounds.organizationId, applicationCases.organizationId),
        eq(fundingRounds.id, applicationCases.roundId),
      ),
    )
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(
      and(
        input.roundId ? eq(fundingRounds.id, input.roundId) : undefined,
        relationships ? or(...Object.values(relationships)) : undefined,
        input.after ? gt(applicationCases.id, input.after) : undefined,
      ),
    )
    .orderBy(applicationCases.id)
    .limit(input.limit + 1);
  return rows.map(withRequestedMoney);
};

export const readApplicationContext = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; applicationId: string },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const [row] = await db
    .select({
      ...applicationFields,
      criteriaVersion: fundingRounds.criteriaVersion,
      roundEndedAt: fundingRounds.endedAt,
      roundPreparationRevision: fundingRounds.revision,
      lastIntakeRevision: applicationCases.revision,
      lastRecommendationRevision: recommendationRevision,
    })
    .from(applicationCases)
    .innerJoin(
      materialVersions,
      and(
        eq(materialVersions.caseId, applicationCases.id),
        eq(materialVersions.version, applicationCases.materialVersion),
      ),
    )
    .innerJoin(
      fundingRounds,
      and(
        eq(fundingRounds.organizationId, applicationCases.organizationId),
        eq(fundingRounds.id, applicationCases.roundId),
      ),
    )
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(eq(applicationCases.id, input.applicationId));
  if (!row) {
    return undefined;
  }
  const decision = (await readDecisionStatesMap(db, [row.applicationId])).get(row.applicationId);
  return {
    ...withRequestedDisplay(withRequestedMoney(row)),
    roundEndedAt: row.roundEndedAt?.toISOString() ?? null,
    decision: decision?.versions[0] ?? null,
  };
};
