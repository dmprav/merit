import type { createAssistantTurns } from "@merit/assistant/server";
import type { AssistantActivities } from "@merit/assistant/workflow";
import { withHeartbeat } from "@merit/workflows";

import { reported } from "./reported";

export type AssistantActivityDependencies = {
  /** False when no model is configured: nothing runs. */
  configured: boolean;
  turns: Pick<ReturnType<typeof createAssistantTurns>, "advance">;
};

/**
 * The turn activity. It runs one step of a conversation under its owner's authority and returns
 * whether the step progressed. It heartbeats while the step runs, so a worker that dies mid-turn
 * is noticed within the heartbeat timeout. The model request observes activity cancellation
 * and independently checks that its own attempt is still current and authorized.
 */
export const createAssistantActivities = ({
  configured,
  turns,
}: AssistantActivityDependencies): AssistantActivities => ({
  advanceAssistantConversation: reported(
    "assistant.advance",
    async ({ userId, workspaceSlug, conversationId }) =>
      configured
        ? withHeartbeat((cancellation) =>
            turns.advance({ userId }, workspaceSlug, conversationId, cancellation),
          )
        : "finished",
    (work) => work.traceparent,
  ),
});
