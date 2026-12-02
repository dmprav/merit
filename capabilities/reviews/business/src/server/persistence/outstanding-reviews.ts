import { and, eq, ne } from "drizzle-orm";

import type { Database } from "@merit/db";

import { reviewAssignments } from "./reviewer-schema";
import { reviewRequests, reviewStates } from "./schema";

/** The requests and linked assignments that closing this case will cancel. */
export const readOutstandingCaseReviews = (db: Database, caseId: string) =>
  db
    .select({
      request: {
        id: reviewRequests.id,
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
    .where(and(eq(reviewRequests.caseId, caseId), eq(reviewRequests.status, "outstanding")))
    .orderBy(reviewRequests.position, reviewRequests.id);
