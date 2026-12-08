import type { Transaction } from "@merit/db";

import { insertRun } from "./persistence/commands/ai-review-runs";
import { insertAiReview } from "./persistence/commands/ai-reviews";

export { insertDemoReviews } from "./persistence/commands/reviews";
export { createReviewerAssignment } from "./persistence/commands/reviewer";

/** Records the completed run and immutable output of a prepared demo review together. */
export const insertDemoAiReview = async (
  tx: Transaction,
  value: Parameters<typeof insertAiReview>[1],
) => {
  const {
    organizationId,
    runId,
    caseId,
    roundId,
    applicationVersion,
    criteriaVersion,
    provider,
    model,
    provenance,
    runBy,
    recordedAt,
  } = value;
  await insertRun(tx, {
    organizationId,
    runId,
    caseId,
    roundId,
    applicationVersion,
    criteriaVersion,
    provider,
    model,
    provenance,
    userId: runBy.userId,
    recordedAt,
    state: "saved",
  });
  return insertAiReview(tx, value);
};
