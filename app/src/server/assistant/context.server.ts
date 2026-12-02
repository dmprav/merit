import type { Message, HistoryWindow } from "@merit/assistant/domain";
import { selectModelHistory } from "@merit/assistant/history";
import { observationTool } from "@merit/assistant/observation";

type WireMessage =
  | { role: "system" | "user" | "assistant"; content: string }
  | {
      role: "assistant";
      content: null;
      tool_calls: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }>;
    }
  | { role: "tool"; tool_call_id: string; content: string };

const wire = (item: Message, index: number): WireMessage[] => {
  if (item.role === "user") {
    return [
      {
        role: "user",
        content: item.page
          ? JSON.stringify({ request: item.text, attachedPage: item.page })
          : item.text,
      },
    ];
  }
  if (item.role === "assistant") {
    return [{ role: "assistant", content: item.text }];
  }
  const id = `merit_${index}`;
  return [
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id,
          type: "function",
          function: { name: item.name, arguments: JSON.stringify({ input: item.input }) },
        },
      ],
    },
    {
      role: "tool",
      tool_call_id: id,
      content: JSON.stringify({
        result: item.result,
        evidence:
          item.name === observationTool.name
            ? item.citations.map(({ key }) => key)
            : item.citations,
      }),
    },
  ];
};

export const providerHistory = (messages: Message[], window?: HistoryWindow): WireMessage[] => {
  const { entries, shortened } = selectModelHistory(messages, wire, window);
  if (shortened) {
    entries.unshift({
      role: "system",
      content:
        "Some earlier history or large tool outputs were omitted from this request. Use read_observation with the observation number or a saved citation key (for example E1) to read omitted details or evidence keys. Saved evidence keys identify the original versions.",
    });
  }
  return entries;
};
