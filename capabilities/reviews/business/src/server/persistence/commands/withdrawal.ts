import { and, eq, sql } from "drizzle-orm";

import { applicationCases, materialVersions } from "@merit/applications/schema";
import { currentApplicationMaterialJoin } from "@merit/applications/scope";
import type { ApplicationReviewWork } from "@merit/applications/server/grant-work";
import type { Transaction } from "@merit/db";
import type { Actor } from "@merit/identity";
import type { RoundClosureWork } from "@merit/rounds/server/grant-work";

import { reviewAuditActions } from "../../../domain/audit-actions";
import { readOutstandingReviews } from "../outstanding-reviews";
import { recordReviewAuditEvents } from "./audit-events";
import { updateParticipatingRequests } from "./participating-requests";
import { reviewRequestEvent } from "./review-request-events";
import { cancelReviewerAssignments } from "./reviewer-events";

/**
 * Closes every outstanding request because the application was withdrawn, records the same
 * cancellation fact a manager's cancellation does, and ends the reviewer access linked to each.
 * Received and cancelled requests, assessments, and private drafts are untouched.
 */
export const closeReviewsForWithdrawal: ApplicationReviewWork["closeForWithdrawal"] = (
  locked,
  recorder,
) => closeOutstandingCaseReviews(locked, [locked.caseId], recorder, "application_withdrawn");

export const closeReviewsForRoundClosure: RoundClosureWork["closeReviews"] = (
  locked,
  caseIds,
  recorder,
) => closeOutstandingCaseReviews(locked, caseIds, recorder, "round_ended");

const closeOutstandingCaseReviews = async (
  { tx, organizationId, roundId }: { tx: Transaction; organizationId: string; roundId: string },
  caseIds: readonly string[],
  { actor, name }: { actor: Actor; name: string },
  cause: "application_withdrawn" | "round_ended",
) => {
  if (!caseIds.length) {
    return;
  }
  const owners = await tx
    .select({ caseId: applicationCases.id, title: materialVersions.title })
    .from(applicationCases)
    .innerJoin(materialVersions, currentApplicationMaterialJoin)
    .where(
      and(
        sql`${applicationCases.id} = any(${sql.param(caseIds)}::text[])`,
        eq(applicationCases.organizationId, organizationId),
        eq(applicationCases.roundId, roundId),
      ),
    );
  const titles = new Map(owners.map(({ caseId, title }) => [caseId, title]));
  if (titles.size !== new Set(caseIds).size) {
    throw new Error("Application does not belong to the locked round");
  }

  const outstanding = await readOutstandingReviews(tx, { organizationId, roundId, caseIds });
  await updateParticipatingRequests(
    tx,
    outstanding.map(({ request }) => ({ caseId: request.caseId, requestId: request.id })),
    { status: "cancelled", actor, name, cause },
  );
  const revisions = new Map<string, number>();
  const events = outstanding.map(({ request, reviewRevision }) => {
    const { caseId } = request;
    const title = titles.get(caseId);
    if (title === undefined) {
      throw new Error("Application does not belong to the locked round");
    }
    // Keep one audit revision per request, in the case's request order.
    const revision = (revisions.get(caseId) ?? reviewRevision ?? 0) + 1;
    revisions.set(caseId, revision);
    return reviewRequestEvent({
      action: reviewAuditActions.requestCancelled,
      organizationId: request.organizationId,
      actor,
      name,
      request,
      revision,
      owner: { caseId, title, roundId },
      cause,
    });
  });
  await recordReviewAuditEvents(tx, events);
  await cancelReviewerAssignments(
    tx,
    outstanding.flatMap(({ assignment }) => (assignment ? [assignment.id] : [])),
    { actor, name },
  );
};
