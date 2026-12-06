import {
  ActivityCancellationType,
  CancellationScope,
  continueAsNew,
  defineSignal,
  isCancellation,
  proxyActivities,
  setHandler,
  sleep,
  workflowInfo,
} from "@temporalio/workflow";

import {
  cancelAiReviewSignal,
  type AiReviewRunInput,
  type ReviewRunActivities,
} from "../api/ai-review-workflow.ts";

const cancel = defineSignal(cancelAiReviewSignal);

/** One provider attempt. Postgres decides the outcome even when Temporal loses an activity reply. */
export const aiReviewRun = async ({ work, turnTaskQueue }: AiReviewRunInput) => {
  const { executeReviewRun } = proxyActivities<ReviewRunActivities>({
    taskQueue: turnTaskQueue,
    startToCloseTimeout: "3 minutes",
    heartbeatTimeout: "10 seconds",
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    retry: { maximumAttempts: 1 },
  });
  // Settlement makes no provider call. Keep retrying this idempotent fence across database outages.
  const { settleInterruptedReviewRun } = proxyActivities<ReviewRunActivities>({
    startToCloseTimeout: "30 seconds",
    retry: { initialInterval: "1 second", maximumInterval: "30 seconds" },
  });
  const attempt = new CancellationScope({ cancellable: true });
  setHandler(cancel, () => attempt.cancel());
  let continueWaiting = false;
  try {
    const waiting = await attempt.run(async () => {
      while ((await executeReviewRun(work)) === "waiting") {
        await sleep("5 seconds");
        if (workflowInfo().continueAsNewSuggested) {
          return true;
        }
      }
      return false;
    });
    continueWaiting = waiting && !attempt.consideredCancelled;
  } catch (error) {
    // A signalled run already committed its cancellation. End its workflow normally.
    if (
      !isCancellation(error) ||
      !attempt.consideredCancelled ||
      CancellationScope.current().consideredCancelled
    ) {
      throw error;
    }
  } finally {
    if (!continueWaiting) {
      // A lost reply may mean a crash after claim, or even after saving. Only a still-running
      // claim becomes unconfirmed. Closing an unclaimed run fences a late activity before it sends.
      await CancellationScope.nonCancellable(() => settleInterruptedReviewRun(work));
    }
  }
  if (continueWaiting) {
    // A busy result leaves the queued row intact for the next execution of this workflow.
    return continueAsNew<typeof aiReviewRun>({ work, turnTaskQueue });
  }
};
