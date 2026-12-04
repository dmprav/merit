import { and, eq, gt, sql } from "drizzle-orm";

import { applicationCases } from "@merit/applications/schema";
import { auditEvents } from "@merit/audit/schema";
import type { Database } from "@merit/db";
import { decisionAuditAction } from "@merit/decisions/domain";
import { committeeDecisionVersions } from "@merit/decisions/schema";
import { authorizedWorkspaces } from "@merit/organizations/scope";
import { recommendationVersions } from "@merit/recommendations/schema";
import { readReviewSummaryPage, reviewRevision } from "@merit/reviews/scope";
import { fundingRounds } from "@merit/rounds/schema";

type HistorySummaryInput = {
  workspaceSlug: string;
  applicationId: string;
  history: "intake" | "recommendation" | "decision";
  afterRevision?: number;
  limit: number;
};

// Versions, not audit events, are a decision's history: a seeded demo decision has no event.
const readDecisionHistorySummaries = async (
  db: Database,
  workspace: ReturnType<typeof authorizedWorkspaces>,
  input: HistorySummaryInput,
) => {
  const rows = await db
    .select({
      revision: committeeDecisionVersions.revision,
      recordedAt: committeeDecisionVersions.recordedAt,
    })
    .from(committeeDecisionVersions)
    .innerJoin(applicationCases, eq(applicationCases.id, committeeDecisionVersions.caseId))
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(
      and(
        eq(applicationCases.id, input.applicationId),
        input.afterRevision === undefined
          ? undefined
          : gt(committeeDecisionVersions.revision, input.afterRevision),
      ),
    )
    .orderBy(committeeDecisionVersions.revision)
    .limit(input.limit + 1);
  return rows.map(({ revision, recordedAt }) => ({
    revision,
    action: decisionAuditAction(revision),
    recordedAt,
  }));
};

export const readApplicationHistorySummaries = (
  db: Database,
  actor: string,
  input: HistorySummaryInput,
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  // History remains available after an eligible record is deleted. Workspace
  // authorization is joined to the history owner's organization on every call.
  const history = auditEvents;
  if (input.history === "recommendation") {
    return db
      .select({
        revision: recommendationVersions.revision,
        action: sql<string>`'recommendation'`,
        recordedAt: recommendationVersions.recordedAt,
      })
      .from(recommendationVersions)
      .innerJoin(applicationCases, eq(applicationCases.id, recommendationVersions.caseId))
      .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
      .where(
        and(
          eq(applicationCases.id, input.applicationId),
          input.afterRevision === undefined
            ? undefined
            : gt(recommendationVersions.revision, input.afterRevision),
        ),
      )
      .orderBy(recommendationVersions.revision)
      .limit(input.limit + 1);
  }
  if (input.history === "decision") {
    return readDecisionHistorySummaries(db, workspace, input);
  }
  return db
    .select({
      revision: sql<number>`${history.targetRevision}`,
      action: history.action,
      recordedAt: history.recordedAt,
    })
    .from(history)
    .innerJoin(workspace, eq(workspace.id, history.organizationId))
    .where(
      and(
        eq(history.targetId, input.applicationId),
        eq(history.targetType, "application"),
        input.afterRevision === undefined
          ? undefined
          : gt(history.targetRevision, input.afterRevision),
      ),
    )
    .orderBy(history.targetRevision)
    .limit(input.limit + 1);
};

export const readReviewSummaries = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; applicationId: string; after?: string; limit: number },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const [selected] = await db
    .select({
      caseId: applicationCases.id,
      roundId: fundingRounds.id,
      applicationVersion: applicationCases.materialVersion,
      reviewRevision,
      criteriaVersion: fundingRounds.criteriaVersion,
    })
    .from(applicationCases)
    .innerJoin(
      fundingRounds,
      and(
        eq(fundingRounds.organizationId, applicationCases.organizationId),
        eq(fundingRounds.id, applicationCases.roundId),
      ),
    )
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(eq(applicationCases.id, input.applicationId));
  return selected ? readReviewSummaryPage(db, selected, input) : undefined;
};
