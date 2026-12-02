import type { ProviderAttempt } from "@merit/organizations/domain/provider-attempt";

import type { Message, HistoryWindow } from "../domain/state";
import type { AssistantCatalog } from "../domain/tools";

type ModelTool = Awaited<ReturnType<AssistantCatalog["list"]>>[number];

export type AssistantDecision =
  | { kind: "answer" | "clarification"; text: string }
  | {
      kind: "calls";
      calls: Array<{ name: string; input: Record<string, unknown>; dependsOn?: number[] }>;
    };

export type AssistantModel = (
  messages: Message[],
  tools: ModelTool[],
  guidance?: string,
  signal?: AbortSignal,
  attempt?: ProviderAttempt,
  historyWindow?: HistoryWindow,
) => Promise<AssistantDecision>;
