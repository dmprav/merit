import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

import { applicationCases } from "@merit/applications/schema";
import type { Actor } from "@merit/identity";
import type { LockedWorkspace } from "@merit/organizations/locks";
import { fundingRounds } from "@merit/rounds/schema";

import { reviewAssignments } from "../reviewer-schema";
import { updateParticipatingRequests } from "./participating-requests";
import { cancelReviewerAssignments } from "./reviewer-events";

export const revokeMembershipReviews = async (
  { tx, organizationId }: LockedWorkspace<"update">,
  input: {
    membershipId: string;
    userId: string;
    actor: Actor;
    name: string;
  },
) => {
  const assignments = await tx
    .select({
      id: reviewAssignments.id,
      caseId: reviewAssignments.caseId,
      requestId: reviewAssignments.requestId,
      assessmentId: reviewAssignments.assessmentId,
      endedAt: fundingRounds.endedAt,
    })
    .from(reviewAssignments)
    .innerJoin(applicationCases, eq(applicationCases.id, reviewAssignments.caseId))
    .innerJoin(fundingRounds, eq(fundingRounds.id, applicationCases.roundId))
    .where(
      and(
        eq(reviewAssignments.organizationId, organizationId),
        eq(reviewAssignments.membershipId, input.membershipId),
        isNull(reviewAssignments.accessRevokedAt),
        or(
          isNotNull(fundingRounds.endedAt),
          inArray(reviewAssignments.status, ["invited", "accepted", "submitted", "conflict"]),
        ),
      ),
    );
  const ended = assignments.filter(({ endedAt }) => endedAt !== null).map(({ id }) => id);
  if (ended.length) {
    // Revoke access to ended rounds while preserving their recorded participation.
    await tx
      .update(reviewAssignments)
      .set({ accessRevokedAt: new Date() })
      .where(sql`${reviewAssignments.id} = any(${sql.param(ended)}::uuid[])`);
  }
  const active = assignments.filter(({ endedAt }) => endedAt === null);
  const { actor, name } = input;
  await cancelReviewerAssignments(
    tx,
    active.map(({ id }) => id),
    {
      actor,
      name,
      note: "Workspace review responsibilities ended.",
    },
  );
  // The administrator policy requires the assignment to be cancelled before its request.
  await updateParticipatingRequests(
    tx,
    active.filter(({ assessmentId }) => assessmentId === null),
    { status: "cancelled", actor, name },
  );
};
