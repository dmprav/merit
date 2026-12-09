import { and, eq, sql } from "drizzle-orm";

import { materialVersions } from "@merit/applications/schema";

import { reviewAssignments } from "./reviewer-schema";
import { reviewRequests } from "./schema";

export const assignmentRequestJoin = and(
  eq(reviewRequests.caseId, reviewAssignments.caseId),
  eq(reviewRequests.id, reviewAssignments.requestId),
);

export const assignmentMaterialJoin = and(
  eq(materialVersions.caseId, reviewAssignments.caseId),
  eq(materialVersions.version, reviewRequests.applicationVersion),
);

export const assignmentSummary = sql`merit_assignment_summary() shell`;
export const assignmentSummaryJoin = sql`shell.assignment_id = ${reviewAssignments.id}`;
export const reviewerTargetTitle = sql<string>`coalesce(${materialVersions.title}, shell.title)`;
