import type { AssistantReceipt } from "@merit/assistant/tools";

export const receipt = (status: string): AssistantReceipt => ({
  result: { status },
  dependencies: [],
  citations: [],
});
