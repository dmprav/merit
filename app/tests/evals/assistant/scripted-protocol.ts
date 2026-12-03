import { z } from "zod";

import { assertTrial } from "./diagnostic";

export const scriptedModels = {
  openai: { provider: "openai", model: "gpt-4.1-mini" },
  anthropic: { provider: "anthropic", model: "claude-haiku-5-5" },
} as const;

const openAiHistory = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.string().nullable() })),
});

const openAiReply = (choice: Record<string, unknown>) =>
  Response.json({ choices: [choice], usage: { prompt_tokens: 1, completion_tokens: 1 } });

const openAi = {
  receipts: (body: unknown) =>
    openAiHistory
      .parse(body)
      .messages.filter(({ role }) => role === "tool")
      .map(({ content }) => content ?? ""),
  call: (name: string, input: Record<string, unknown>) =>
    openAiReply({
      finish_reason: "tool_calls",
      message: {
        content: null,
        tool_calls: [
          { type: "function", function: { name, arguments: JSON.stringify({ input }) } },
        ],
      },
    }),
  answer: (content: string) => openAiReply({ finish_reason: "stop", message: { content } }),
};

const toolUse = z.object({
  type: z.literal("tool_use"),
  id: z.string().min(1),
  name: z.string().min(1),
  input: z.object({ input: z.record(z.string(), z.unknown()) }),
});
const toolResult = z.object({
  type: z.literal("tool_result"),
  tool_use_id: z.string().min(1),
  content: z.string(),
});
const anthropicHistory = z.object({
  model: z.literal(scriptedModels.anthropic.model),
  thinking: z.object({ type: z.literal("disabled") }),
  messages: z.array(
    z.discriminatedUnion("role", [
      z.object({
        role: z.literal("assistant"),
        content: z.union([z.string(), z.array(toolUse).nonempty()]),
      }),
      z.object({
        role: z.literal("user"),
        content: z.union([z.string(), z.array(toolResult).nonempty()]),
      }),
    ]),
  ),
});

const anthropicReceipts = (body: unknown) => {
  const { messages } = anthropicHistory.parse(body);
  const receipts: string[] = [];
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (!message || typeof message.content === "string") {
      continue;
    }
    const next = messages[index + 1];
    assertTrial(
      message.role === "assistant" &&
        next?.role === "user" &&
        Array.isArray(next.content) &&
        next.content.length === message.content.length,
      "The scripted Anthropic request has unpaired tool uses and results.",
    );
    for (const [position, tool] of message.content.entries()) {
      const result = next.content[position];
      assertTrial(
        result?.tool_use_id === tool.id,
        "The scripted Anthropic tool result has the wrong tool-use ID.",
      );
      receipts.push(result.content);
    }
    index++;
  }
  return receipts;
};

const anthropicReply = (stop_reason: "tool_use" | "end_turn", content: object[]) =>
  Response.json({
    model: scriptedModels.anthropic.model,
    stop_reason,
    content,
    usage: { input_tokens: 1, output_tokens: 1 },
  });

const anthropic = {
  receipts: anthropicReceipts,
  call: (name: string, input: Record<string, unknown>) =>
    anthropicReply("tool_use", [
      { type: "tool_use", id: "toolu_scripted", name, input: { input } },
    ]),
  answer: (text: string) => anthropicReply("end_turn", [{ type: "text", text }]),
};

const protocolFor = (url: string) => {
  if (url === "https://api.openai.com/v1/chat/completions") {
    return openAi;
  }
  assertTrial(url === "https://api.anthropic.com/v1/messages", "Unexpected scripted request.");
  return anthropic;
};

export const readScriptedRequest = async (request: Request) => {
  assertTrial(request.method === "POST", "Unexpected scripted request method.");
  const { receipts, call, answer } = protocolFor(request.url);
  return { receipts: receipts(await request.json()), call, answer };
};
