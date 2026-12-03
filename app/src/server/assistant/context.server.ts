import type { HistoryWindow, Message } from "@merit/assistant/domain";
import { historyOmissionGuidance, selectModelHistory } from "@merit/assistant/history";
import { observationTool } from "@merit/assistant/observation";

type TextEntry = { role: "user" | "assistant"; content: string };

type ToolReceipt = Extract<Message, { role: "tool" }>;

const textEntry = (item: Exclude<Message, ToolReceipt>): TextEntry => ({
  role: item.role,
  content:
    item.role === "user" && item.page
      ? JSON.stringify({ request: item.text, attachedPage: item.page })
      : item.text,
});

const toolEntry = (item: ToolReceipt, position: number) => ({
  id: `merit_${position}`,
  name: item.name,
  input: { input: item.input },
  content: JSON.stringify({
    result: item.result,
    evidence:
      item.name === observationTool.name ? item.citations.map(({ key }) => key) : item.citations,
  }),
});

type OpenAiEntry =
  | TextEntry
  | {
      role: "assistant";
      content: null;
      tool_calls: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

const encodeOpenAi = (item: Message, position: number): OpenAiEntry[] => {
  if (item.role !== "tool") {
    return [textEntry(item)];
  }
  const { id, name, input, content } = toolEntry(item, position);
  return [
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(input) } }],
    },
    { role: "tool", tool_call_id: id, content },
  ];
};

export const openAiHistory = (
  history: Message[],
  instructions: string,
  guidance?: string,
  window?: HistoryWindow,
) => {
  const { entries, shortened } = selectModelHistory(history, encodeOpenAi, window);
  return [
    { role: "system", content: instructions },
    ...(shortened ? [{ role: "system", content: historyOmissionGuidance }] : []),
    ...entries,
    ...(guidance ? [{ role: "system", content: guidance }] : []),
  ];
};

type AnthropicEntry =
  | TextEntry
  | {
      role: "assistant";
      content: {
        type: "tool_use";
        id: string;
        name: string;
        input: ReturnType<typeof toolEntry>["input"];
      }[];
    }
  | { role: "user"; content: { type: "tool_result"; tool_use_id: string; content: string }[] };

/** Messages API pairs each tool result with the exact preceding tool use. */
const encodeAnthropic = (item: Message, position: number): AnthropicEntry[] => {
  if (item.role !== "tool") {
    return [textEntry(item)];
  }
  const { id, name, input, content } = toolEntry(item, position);
  return [
    { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
  ];
};

export const anthropicHistory = (
  history: Message[],
  instructions: string,
  guidance?: string,
  window?: HistoryWindow,
) => {
  const { entries, shortened } = selectModelHistory(history, encodeAnthropic, window);
  // A retained observation can precede the earliest retained user message.
  if (entries[0]?.role === "assistant") {
    entries.unshift({ role: "user", content: "Earlier conversation context follows." });
  }
  const system = [instructions, shortened ? historyOmissionGuidance : undefined, guidance];
  return { system: system.filter(Boolean).join("\n\n"), messages: entries };
};
