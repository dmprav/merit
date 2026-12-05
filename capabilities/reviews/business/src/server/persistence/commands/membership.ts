import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";

import { applicationCases } from "@merit/applications/schema";
import type { Transaction } from "@merit/db";
import type { Actor } from "@merit/identity";
import { fundingRounds } from "@merit/rounds/schema";

import { reviewAssignments } from "../reviewer-schema";
import {
  recordReviewerEvent,
  updateParticipatingRequest,
  updateReviewerAssignment,
} from "./reviewer";

/** Organizations holds the exclusive workspace lock before ending membership authority. */
export const revokeMembershipReviews = async (
  tx: Transaction,
  input: {
    organizationId: string;
    membershipId: string;
    userId: string;
    actor: Actor;
    name: string;
  },
) => {
  const assignments = await tx
    .select({ assignment: reviewAssignments, endedAt: fundingRounds.endedAt })
    .from(reviewAssignments)
    .innerJoin(applicationCases, eq(applicationCases.id, reviewAssignments.caseId))
    .innerJoin(fundingRounds, eq(fundingRounds.id, applicationCases.roundId))
    .where(
      and(
        eq(reviewAssignments.organizationId, input.organizationId),
        eq(reviewAssignments.membershipId, input.membershipId),
        isNull(reviewAssignments.accessRevokedAt),
        or(
          isNotNull(fundingRounds.endedAt),
          inArray(reviewAssignments.status, ["invited", "accepted", "submitted", "conflict"]),
        ),
      ),
    );
  for (const { assignment, endedAt } of assignments) {
    if (endedAt) {
      // The membership loses access even if its role is later restored. The round's
      // recorded participation, assessments and audit history remain as confirmed.
      await updateReviewerAssignment(tx, assignment.id, { accessRevokedAt: new Date() });
      continue;
    }
    await updateReviewerAssignment(tx, assignment.id, {
      status: "cancelled",
      revision: assignment.revision + 1,
    });
    if (!assignment.assessmentId) {
      await updateParticipatingRequest(tx, {
        caseId: assignment.caseId,
        requestId: assignment.requestId,
        status: "cancelled",
        actor: input.actor,
        name: input.name,
      });
    }
    await recordReviewerEvent(tx, {
      assignmentId: assignment.id,
      actor: input.actor,
      name: input.name,
      action: "cancel",
      note: "Workspace review responsibilities ended.",
    });
  }
};
