import { and, eq, ne, sql, type SQL } from "drizzle-orm";

import type { Database } from "@merit/db";

import { reviewAssignments } from "./reviewer-schema";
import { reviewRequests, reviewStates } from "./schema";

/** The requests and linked assignments that closing these cases will cancel. */
const selectOutstandingReviews = (db: Database, scope: SQL) =>
  db
    .select({
      request: {
        id: reviewRequests.id,
        caseId: reviewRequests.caseId,
        organizationId: reviewRequests.organizationId,
        reviewer: reviewRequests.reviewer,
        contactId: reviewRequests.contactId,
        applicationVersion: reviewRequests.applicationVersion,
        criteriaVersion: reviewRequests.criteriaVersion,
      },
      reviewRevision: reviewStates.revision,
      assignment: {
        id: reviewAssignments.id,
        revision: reviewAssignments.revision,
        createdAt: reviewAssignments.createdAt,
      },
    })
    .from(reviewRequests)
    .leftJoin(reviewStates, eq(reviewStates.caseId, reviewRequests.caseId))
    .leftJoin(
      reviewAssignments,
      and(
        eq(reviewAssignments.caseId, reviewRequests.caseId),
        eq(reviewAssignments.requestId, reviewRequests.id),
        ne(reviewAssignments.status, "cancelled"),
      ),
    )
    .where(and(scope, eq(reviewRequests.status, "outstanding")))
    .orderBy(reviewRequests.caseId, reviewRequests.position, reviewRequests.id);

export const readOutstandingCaseReviews = (db: Database, caseId: string) =>
  selectOutstandingReviews(db, eq(reviewRequests.caseId, caseId));

export const readOutstandingReviews = (
  db: Database,
  scope: { organizationId: string; roundId: string; caseIds: readonly string[] },
) =>
  selectOutstandingReviews(
    db,
    sql`${reviewRequests.organizationId} = ${scope.organizationId}
    and ${reviewRequests.criteriaRoundPublicId} = ${scope.roundId}
    and ${reviewRequests.caseId} = any(${sql.param(scope.caseIds)}::text[])`,
  );
