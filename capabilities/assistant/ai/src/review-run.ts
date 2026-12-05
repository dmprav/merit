import type { AssistantPreview, AssistantReviewOutcome } from "@merit/assistant/tools";
import type { AiReviewOperationResult } from "@merit/reviews/api";

import { permitsAll } from "./authority";
import { savedReviewReceipt } from "./evidence";
import type { AssistantContext } from "./operations";
import { receipt } from "./receipt";
import type { ToolInput } from "./tool-types";

/** Observe the exact accepted run, including when its save races with Stop. */
export const readReviewOutcome = async (
  context: AssistantContext,
  { applicationId, runId }: ToolInput<"run_ai_review">,
  approved: AssistantPreview,
): Promise<AssistantReviewOutcome | undefined> => {
  const { actor, workspaceSlug, ops } = context;
  const found = await ops.reviews.getAiReviewRun(actor, {
    workspaceSlug,
    publicId: applicationId,
    runId,
  });
  return reviewRunReceipt(context, applicationId, approved, found);
};

export const cancelReviewOutcome = async (
  context: AssistantContext,
  { applicationId, runId }: ToolInput<"run_ai_review">,
  approved: AssistantPreview,
): Promise<AssistantReviewOutcome | undefined> => {
  const { actor, workspaceSlug, ops } = context;
  const found = await ops.reviews.cancelAiReviewRun(actor, {
    workspaceSlug,
    publicId: applicationId,
    runId,
  });
  return reviewRunReceipt(context, applicationId, approved, found);
};

const reviewRunReceipt = async (
  context: AssistantContext,
  applicationId: string,
  approved: AssistantPreview,
  found: AiReviewOperationResult,
): Promise<AssistantReviewOutcome | undefined> => {
  if (found.status === "not_found") {
    // The lookup also returns not_found when the actor loses access during the step.
    return (await permitsAll(context, [{ kind: "grants" }]))
      ? { ...receipt("cancelled"), kind: "stopped" }
      : undefined;
  }
  if (found.status !== "ok") {
    return undefined;
  }
  switch (found.run.state) {
    case "saved":
      return { ...savedReviewReceipt(applicationId, found.run.review), kind: "completed" };
    case "queued":
    case "running":
      return { ...receipt("pending"), kind: "pending" };
    case "cancelled":
      return { ...receipt("cancelled"), kind: "stopped" };
    case "unconfirmed":
    case "failed":
      return {
        ...receipt(found.run.state),
        result: {
          status: found.run.state,
          ...(found.run.retryAt && { retryAt: found.run.retryAt }),
        },
        kind: "failed",
        retry: approved,
      };
  }
};
