import { expect, it, vi } from "vite-plus/test";

import type { AiReviewRunInput, ReviewRunActivities } from "../api/ai-review-workflow";
import { aiReviewRun } from "./ai-review.workflow";

const temporal = vi.hoisted(() => ({
  executeReviewRun: vi.fn<ReviewRunActivities["executeReviewRun"]>(),
  settleInterruptedReviewRun: vi.fn<ReviewRunActivities["settleInterruptedReviewRun"]>(),
  continueAsNew: vi.fn<(input: AiReviewRunInput) => Promise<never>>(),
  sleep: vi.fn(),
}));

vi.mock("@temporalio/workflow", () => ({
  ActivityCancellationType: { WAIT_CANCELLATION_COMPLETED: "WAIT_CANCELLATION_COMPLETED" },
  CancellationScope: class {
    consideredCancelled = false;

    static nonCancellable(operation: () => Promise<void>) {
      return operation();
    }

    run<T>(operation: () => Promise<T>) {
      return operation();
    }
  },
  defineSignal: vi.fn(),
  isCancellation: () => false,
  setHandler: vi.fn(),
  proxyActivities: () => temporal,
  sleep: temporal.sleep,
  continueAsNew: temporal.continueAsNew,
  workflowInfo: () => ({ continueAsNewSuggested: true }),
}));

it("continues waiting in a fresh history without settling the queued review", async () => {
  const input = {
    work: { organizationId: "workspace", runId: "run", traceparent: "trace" },
    turnTaskQueue: "turns",
  };
  const continued = new Error("Continued as new");
  temporal.executeReviewRun.mockResolvedValueOnce("waiting");
  temporal.continueAsNew.mockRejectedValueOnce(continued);

  await expect(aiReviewRun(input)).rejects.toBe(continued);

  expect(temporal.executeReviewRun).toHaveBeenCalledExactlyOnceWith(input.work);
  expect(temporal.sleep).toHaveBeenCalledExactlyOnceWith("5 seconds");
  expect(temporal.continueAsNew).toHaveBeenCalledExactlyOnceWith(input);
  expect(temporal.settleInterruptedReviewRun).not.toHaveBeenCalled();
});
