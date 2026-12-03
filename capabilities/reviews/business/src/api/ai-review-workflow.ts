import type { AiReviewRunWork } from "../domain/ai-review/ai-review";

export type AiReviewRunInput = {
  work: AiReviewRunWork & { traceparent?: string };
  turnTaskQueue: string;
};

export type ReviewRunActivities = {
  executeReviewRun: (work: AiReviewRunInput["work"]) => Promise<void>;
  settleInterruptedReviewRun: (work: AiReviewRunWork) => Promise<void>;
};

export const aiReviewRunWorkflowType = "aiReviewRun";
export const cancelAiReviewSignal = "cancelReview";

/** Derived from the committed run so recovery starts the same workflow. */
export const aiReviewRunWorkflowId = ({ organizationId, runId }: AiReviewRunWork) =>
  `ai-review:${organizationId}:${runId}`;
