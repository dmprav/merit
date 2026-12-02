import { and, eq, isNull, or, sql } from "drizzle-orm";

import { accessScope } from "@merit/access/scope";
import { appUsers } from "@merit/auth/schema";
import type { Database } from "@merit/db";
import { memberships, organizations } from "@merit/organizations/schema";
import { activeOrganization, membershipScope } from "@merit/organizations/scope";

import { reviewAssignments } from "./reviewer-schema";

const assignmentMembership = and(
  isNull(reviewAssignments.accessRevokedAt),
  eq(memberships.id, reviewAssignments.membershipId),
  or(
    isNull(reviewAssignments.reviewerUserId),
    eq(reviewAssignments.reviewerUserId, memberships.userId),
  ),
  membershipScope("assess_grants", reviewAssignments.organizationId),
);

export const currentMembership = sql<boolean>`EXISTS (SELECT 1 FROM ${memberships}
  INNER JOIN ${appUsers} ON ${appUsers.id} = ${memberships.userId}
  WHERE ${assignmentMembership})`;

/** Current assignment ownership and evidence access, without loading grant material. */
export const reviewerAssignmentAuthority = (db: Database, userId: string) =>
  db
    .select({
      id: reviewAssignments.id,
      organizationId: reviewAssignments.organizationId,
      status: reviewAssignments.status,
      evidenceAvailable: accessScope("work_on_review", {
        "subject.userId": appUsers.id,
        "subject.active": appUsers.active,
        "subject.organizationId": memberships.organizationId,
        "subject.role": memberships.role,
        "resource.organizationId": reviewAssignments.organizationId,
        "resource.reviewerUserId": reviewAssignments.reviewerUserId,
        "resource.reviewStatus": reviewAssignments.status,
        "resource.reviewMembershipCurrent": sql`true`,
      }).as("evidence_available"),
    })
    .from(reviewAssignments)
    .innerJoin(organizations, eq(organizations.id, reviewAssignments.organizationId))
    .innerJoin(memberships, eq(memberships.id, reviewAssignments.membershipId))
    .innerJoin(appUsers, eq(appUsers.id, memberships.userId))
    .where(and(eq(appUsers.id, userId), assignmentMembership, activeOrganization))
    .as("reviewer_assignment_authority");

export const readAssignmentPermissions = (db: Database, userId: string, ids: string[]) => {
  const authority = reviewerAssignmentAuthority(db, userId);
  return db
    .select({
      id: authority.id,
      status: authority.status,
      evidenceAvailable: authority.evidenceAvailable,
    })
    .from(authority)
    .where(sql`${authority.id} = ANY(${sql.param(ids)}::uuid[])`);
};
