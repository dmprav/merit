import { recordSchema, type AssistantReceipt } from "@merit/assistant/tools";

export const fields = (value: unknown) => recordSchema.safeParse(value).data ?? {};

export const receipt = (status: string): AssistantReceipt => ({
  result: { status },
  dependencies: [],
  citations: [],
});
