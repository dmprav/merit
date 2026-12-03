import { expect, it } from "vite-plus/test";

import {
  aiReviewRunWorkflowId,
  aiReviewRunWorkflowType,
  cancelAiReviewSignal,
} from "./ai-review-workflow";

it("addresses the review run workflow and its cancellation signal", () => {
  expect(aiReviewRunWorkflowType).toBe("aiReviewRun");
  expect(aiReviewRunWorkflowId({ organizationId: "workspace-a", runId: "run-b" })).toBe(
    "ai-review:workspace-a:run-b",
  );
  expect(cancelAiReviewSignal).toBe("cancelReview");
});
