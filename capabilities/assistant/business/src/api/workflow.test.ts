import { expect, it } from "vite-plus/test";

import {
  assistantConversationWorkflowId,
  assistantConversationWorkflowType,
  assistantWakeSignal,
} from "./workflow";

it("addresses the conversation workflow and its wake signal", () => {
  expect(assistantConversationWorkflowType).toBe("assistantConversation");
  expect(assistantConversationWorkflowId("conversation-a")).toBe(
    "assistant-conversation:conversation-a",
  );
  expect(assistantWakeSignal).toBe("wake");
});
