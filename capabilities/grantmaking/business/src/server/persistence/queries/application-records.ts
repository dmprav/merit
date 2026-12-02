import { readWorkingRevisionsMap } from "@merit/applications/scope";
import type { Database } from "@merit/db";
import { readOutstandingCaseReviews, readReviewRequestRecord } from "@merit/reviews/scope";

import { contentFingerprint } from "./reading";

export { readAssessmentVersion } from "@merit/reviews/scope";

export const readWorkingRevision = async (tx: Database, applicationId: string) => {
  const draft = (await readWorkingRevisionsMap(tx, [applicationId])).get(applicationId) ?? null;
  return { draft, fingerprint: await contentFingerprint(JSON.stringify(draft)) };
};

export const readReviewRequest = async (tx: Database, applicationId: string, requestId: string) => {
  const request = await readReviewRequestRecord(tx, applicationId, requestId);
  if (!request) {
    return undefined;
  }
  const { id, reviewer, contactId, status } = request;
  return {
    id,
    reviewer,
    contactId,
    status,
    fingerprint: await contentFingerprint(JSON.stringify(request)),
  };
};

export const readWithdrawalReviews = async (tx: Database, applicationId: string) => {
  const outstanding = await readOutstandingCaseReviews(tx, applicationId);
  return {
    requests: outstanding
      .map(({ request, reviewRevision }) => ({
        id: request.id,
        reviewer: request.reviewer,
        revision: reviewRevision ?? 0,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    assignments: outstanding
      .flatMap(({ request, assignment }) =>
        assignment ? [{ ...assignment, reviewer: request.reviewer }] : [],
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
      .map(({ id, reviewer, revision }) => ({ id, reviewer, revision })),
  };
};
