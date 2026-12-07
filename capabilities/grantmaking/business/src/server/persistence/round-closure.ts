import { and, desc, eq, isNull, max, sql } from "drizzle-orm";

import { applicationCases } from "@merit/applications/schema";
import { sha256Hex } from "@merit/crypto";
import type { Database } from "@merit/db";
import { committeeDecisionVersions, decisionConditionConfirmations } from "@merit/decisions/schema";
import { authorizedWorkspaces } from "@merit/organizations/scope";
import { reviewRequests } from "@merit/reviews/schema";
import { fundingRounds } from "@merit/rounds/schema";

import { summarizeRoundDecisions } from "../../domain/round-closure";

/** Read under the workspace snapshot, or after acquiring the exclusive round lock. */
export const readClosureFacts = async (
  db: Database,
  round: {
    id: string;
    organizationId: string;
    revision: number;
    endedAt: Date | null;
  },
) => {
  const scope = and(
    eq(applicationCases.organizationId, round.organizationId),
    eq(applicationCases.roundId, round.id),
  );
  const head = db
    .select({
      revision: committeeDecisionVersions.revision,
      outcome: committeeDecisionVersions.outcome,
      amount: committeeDecisionVersions.amountMinorUnits,
      conditions: committeeDecisionVersions.conditions,
    })
    .from(committeeDecisionVersions)
    .where(eq(committeeDecisionVersions.caseId, applicationCases.id))
    .orderBy(desc(committeeDecisionVersions.revision))
    .limit(1)
    .as("decision_head");
  const applications = await db
    .select({
      publicId: applicationCases.id,
      title: applicationCases.searchTitle,
      revision: head.revision,
      outcome: head.outcome,
      amount: head.amount,
      conditions: head.conditions,
      confirmedAt: decisionConditionConfirmations.confirmedAt,
    })
    .from(applicationCases)
    .leftJoinLateral(head, sql`true`)
    .leftJoin(
      decisionConditionConfirmations,
      and(
        eq(decisionConditionConfirmations.caseId, applicationCases.id),
        eq(decisionConditionConfirmations.decisionRevision, head.revision),
      ),
    )
    .where(and(scope, isNull(applicationCases.withdrawnOn)))
    .orderBy(applicationCases.id);
  const requests = await db
    .select({ caseId: reviewRequests.caseId, id: reviewRequests.id })
    .from(reviewRequests)
    .innerJoin(applicationCases, eq(applicationCases.id, reviewRequests.caseId))
    .where(and(scope, eq(reviewRequests.status, "outstanding")))
    .orderBy(reviewRequests.caseId, reviewRequests.id);
  const token = await sha256Hex(JSON.stringify([round.id, round.revision, applications, requests]));
  return {
    summary: {
      ...summarizeRoundDecisions(applications),
      token,
      endedAt: round.endedAt?.toISOString() ?? null,
      outstandingReviews: requests.length,
    },
    casesWithOutstandingReviews: [...new Set(requests.map((request) => request.caseId))],
  };
};

export const visibleClosureRound = async (
  db: Database,
  userId: string,
  request: { workspaceSlug: string; publicId: string },
) => {
  const workspace = authorizedWorkspaces(db, userId, "work_on_grants", request.workspaceSlug);
  const [row] = await db
    .select({ round: fundingRounds })
    .from(fundingRounds)
    .innerJoin(workspace, eq(workspace.id, fundingRounds.organizationId))
    .where(eq(fundingRounds.id, request.publicId));
  return row?.round;
};

/** When the newest decision version or condition confirmation in the round was recorded. */
export const readLatestClosureActivity = async (
  db: Database,
  round: { id: string; organizationId: string },
) => {
  const scope = and(
    eq(applicationCases.organizationId, round.organizationId),
    eq(applicationCases.roundId, round.id),
  );
  const [[decided], [confirmed]] = await Promise.all([
    db
      .select({ at: max(committeeDecisionVersions.recordedAt) })
      .from(committeeDecisionVersions)
      .innerJoin(applicationCases, eq(applicationCases.id, committeeDecisionVersions.caseId))
      .where(scope),
    db
      .select({ at: max(decisionConditionConfirmations.confirmedAt) })
      .from(decisionConditionConfirmations)
      .innerJoin(applicationCases, eq(applicationCases.id, decisionConditionConfirmations.caseId))
      .where(scope),
  ]);
  const times = [decided?.at, confirmed?.at].filter((at): at is Date => at != null);
  return times.length > 0 ? new Date(Math.max(...times.map((at) => at.getTime()))) : null;
};
