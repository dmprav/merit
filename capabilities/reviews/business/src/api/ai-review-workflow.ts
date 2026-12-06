import type { AiReviewRunWork } from "../domain/ai-review/ai-review";

export type AiReviewRunInput = {
  work: AiReviewRunWork & { traceparent?: string };
  turnTaskQueue: string;
};

/** Waiting means the run is still queued and no provider call was made. */
export type ReviewRunOutcome = "waiting" | void;

export type ReviewRunActivities = {
  executeReviewRun: (work: AiReviewRunInput["work"]) => Promise<ReviewRunOutcome>;
  settleInterruptedReviewRun: (work: AiReviewRunWork) => Promise<void>;
};

export const aiReviewRunWorkflowType = "aiReviewRun";
export const cancelAiReviewSignal = "cancelReview";

/** Derived from the committed run so recovery starts the same workflow. */
export const aiReviewRunWorkflowId = ({ organizationId, runId }: AiReviewRunWork) =>
  `ai-review:${organizationId}:${runId}`;
