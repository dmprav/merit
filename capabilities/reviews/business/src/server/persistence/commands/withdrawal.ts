import { and, eq } from "drizzle-orm";

import { applicationCases, materialVersions } from "@merit/applications/schema";
import type { ApplicationReviewWork } from "@merit/applications/server/grant-work";
import type { Transaction } from "@merit/db";
import type { Actor } from "@merit/identity";
import type { RoundClosureWork } from "@merit/rounds/server/grant-work";

import { reviewAuditActions } from "../../../domain/audit-actions";
import { readOutstandingCaseReviews } from "../outstanding-reviews";
import { reviewStates } from "../schema";
import { recordReviewRequestEvent } from "./review-request-events";
import { cancelReviewerAssignment, updateParticipatingRequest } from "./reviewer";

/**
 * Closes every outstanding request because the application was withdrawn, records the same
 * cancellation fact a manager's cancellation does, and ends the reviewer access linked to each.
 * Received and cancelled requests, assessments, and private drafts are untouched.
 */
export const closeReviewsForWithdrawal: ApplicationReviewWork["closeForWithdrawal"] = (
  locked,
  recorder,
) => closeOutstandingCaseReviews(locked, recorder, "application_withdrawn");

export const closeReviewsForRoundClosure: RoundClosureWork["closeReviews"] = (
  { tx, organizationId, roundId },
  caseId,
  recorder,
) => closeOutstandingCaseReviews({ tx, organizationId, roundId, caseId }, recorder, "round_ended");

const closeOutstandingCaseReviews = async (
  {
    tx,
    organizationId,
    roundId,
    caseId,
  }: {
    tx: Transaction;
    organizationId: string;
    roundId: string;
    caseId: string;
  },
  { actor, name }: { actor: Actor; name: string },
  cause: "application_withdrawn" | "round_ended",
) => {
  const [owner] = await tx
    .select({ title: materialVersions.title })
    .from(applicationCases)
    .innerJoin(
      materialVersions,
      and(
        eq(materialVersions.caseId, applicationCases.id),
        eq(materialVersions.version, applicationCases.materialVersion),
      ),
    )
    .where(
      and(
        eq(applicationCases.id, caseId),
        eq(applicationCases.organizationId, organizationId),
        eq(applicationCases.roundId, roundId),
      ),
    );
  if (!owner) {
    throw new Error("Application does not belong to the locked round");
  }

  const outstanding = await readOutstandingCaseReviews(tx, caseId);
  for (const { request, assignment } of outstanding) {
    await updateParticipatingRequest(tx, {
      caseId,
      requestId: request.id,
      status: "cancelled",
      actor,
      name,
      cause,
    });
    const [state] = await tx
      .select({ revision: reviewStates.revision })
      .from(reviewStates)
      .where(eq(reviewStates.caseId, caseId));
    await recordReviewRequestEvent(tx, {
      action: reviewAuditActions.requestCancelled,
      organizationId: request.organizationId,
      actor,
      name,
      request,
      revision: state?.revision ?? 0,
      owner: { caseId, title: owner.title, roundId },
      cause,
    });
    if (assignment) {
      await cancelReviewerAssignment(tx, assignment, actor, name);
    }
  }
};
