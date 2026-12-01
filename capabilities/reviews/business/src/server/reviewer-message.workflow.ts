import { isCancellation, patched, proxyActivities } from "@temporalio/workflow";

import type {
  ReviewerMessageActivities,
  ReviewerMessageInput,
  ReviewerMessageTiming,
  ReviewerMessageWork,
} from "./commands/reviewer-delivery.ts";

type DeliveryActivities = Pick<
  ReviewerMessageActivities,
  "failReviewerMessage" | "reviewerDeliveryToken" | "sendReviewerMessage"
>;

/** One send, including the token captured for runs that record it before the send. */
const deliverReviewerMessageAttempt = async (
  work: ReviewerMessageWork,
  bindsAttemptToken: boolean,
  activities: DeliveryActivities,
) => {
  // A reclaim during the retries rotates the token. The failure then leaves that replacement
  // pending instead of recording the old attempt.
  const deliveryToken = bindsAttemptToken
    ? await activities.reviewerDeliveryToken(work)
    : undefined;
  if (deliveryToken === null) {
    return "stopped";
  }
  try {
    return await activities.sendReviewerMessage(work);
  } catch (error) {
    if (isCancellation(error)) {
      throw error;
    }
    return activities.failReviewerMessage(
      deliveryToken === undefined ? work : { ...work, deliveryToken },
    );
  }
};

const defaultTiming: ReviewerMessageTiming = {
  attemptTimeoutMs: 10_000,
  windowMs: 15 * 60_000,
  initialIntervalMs: 5000,
  maximumIntervalMs: 120_000,
};

/**
 * Deliver one reviewer invitation or submission email. The message stays `pending` while the
 * send activity retries with backoff for about 15 minutes; after the final failure the
 * outcome is recorded as `failed`, and a manual retry of that failure during this run starts
 * another round. Every attempt rechecks the message, its assignment and the
 * member's access, so the workflow ends quietly once the message is no longer current.
 * The input holds identifiers and timings only.
 */
export const reviewerMessage = async ({ timing, ...work }: ReviewerMessageInput) => {
  const wanted = { ...defaultTiming, ...timing };
  const { sendReviewerMessage } = proxyActivities<ReviewerMessageActivities>({
    startToCloseTimeout: wanted.attemptTimeoutMs,
    scheduleToCloseTimeout: wanted.windowMs,
    retry: {
      initialInterval: wanted.initialIntervalMs,
      backoffCoefficient: 2,
      maximumInterval: wanted.maximumIntervalMs,
    },
  });
  const { failReviewerMessage, reviewerMessageRetried, reviewerDeliveryToken } =
    proxyActivities<ReviewerMessageActivities>({
      startToCloseTimeout: "10 seconds",
      retry: { initialInterval: "1 second", maximumInterval: "30 seconds", maximumAttempts: 8 },
    });
  // A manager can retry a failed message while this run is still open, which puts it back to
  // `pending`. The run then delivers it again, so the retry is never lost to the closing window.
  // Runs started before the attempt token recorded send first. Replay them that way until they
  // close; both releases share this history through the rollback window.
  const bindsAttemptToken = patched("reviewer-message-attempt-token");
  const activities = { failReviewerMessage, reviewerDeliveryToken, sendReviewerMessage };
  for (;;) {
    const outcome = await deliverReviewerMessageAttempt(work, bindsAttemptToken, activities);
    if (outcome !== "failed" || !(await reviewerMessageRetried(work))) {
      return outcome;
    }
  }
};
