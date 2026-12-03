import { z } from "zod";

import {
  assistantDecisionForCalls,
  assistantModelInstructions,
  assistantModelTools,
  type AssistantDecision,
  type AssistantModel,
} from "@merit/assistant/model";

import { requestAiProvider } from "../provider-request.server";
import type { AiProviderConfig } from "../runtime-config.server";
import { anthropicHistory, openAiHistory } from "./context.server";

const completion = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.enum(["stop", "tool_calls"]),
        message: z.object({
          content: z.string().nullable(),
          tool_calls: z
            .array(
              z.object({
                type: z.literal("function"),
                function: z.object({ name: z.string(), arguments: z.string() }),
              }),
            )
            .min(1)
            .max(32)
            .optional(),
        }),
      }),
    )
    .length(1),
});

const anthropicReply = z.object({
  stop_reason: z.enum(["end_turn", "tool_use"]),
  content: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string() }),
      z.object({ type: z.literal("tool_use"), name: z.string(), input: z.unknown() }),
      z.object({ type: z.enum(["thinking", "redacted_thinking"]) }),
    ]),
  ),
});

const readAnthropicDecision = (reply: unknown): AssistantDecision => {
  const { stop_reason, content } = anthropicReply.parse(reply);
  const calls = content.filter((block) => block.type === "tool_use");
  if (stop_reason === "tool_use" && calls.length > 0 && calls.length <= 32) {
    return assistantDecisionForCalls(calls.map(({ name, input }) => ({ name, args: input })));
  }
  const text = content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
  if (stop_reason === "end_turn" && !calls.length && text.trim()) {
    return { kind: "answer", text };
  }
  throw new Error("Claude returned an incomplete decision.");
};

export const createAssistantModel =
  (config: AiProviderConfig): AssistantModel =>
  async (messages, tools, guidance, signal, attempt, historyWindow) => {
    const modelTools = assistantModelTools(tools);
    if (config.provider === "Anthropic") {
      const body = anthropicHistory(messages, assistantModelInstructions, guidance, historyWindow);
      return readAnthropicDecision(
        await requestAiProvider(
          config,
          {
            ...body,
            // Merit reconstructs tool history from durable receipts; it cannot replay signed thinking blocks.
            ...(config.model === "claude-haiku-5-5" ? { thinking: { type: "disabled" } } : {}),
            tools: modelTools.map(({ name, description, inputSchema }) => ({
              name,
              description,
              input_schema: inputSchema,
            })),
          },
          signal,
          attempt,
        ),
      );
    }
    const reply = await requestAiProvider(
      config,
      {
        messages: openAiHistory(messages, assistantModelInstructions, guidance, historyWindow),
        tools: modelTools.map(({ name, description, inputSchema }) => ({
          type: "function",
          function: { name, description, parameters: inputSchema },
        })),
      },
      signal,
      attempt,
    );
    const [choice] = completion.parse(reply).choices;
    if (choice?.message.tool_calls) {
      return assistantDecisionForCalls(
        choice.message.tool_calls.map(({ function: fn }) => ({
          name: fn.name,
          args: JSON.parse(fn.arguments) as unknown,
        })),
      );
    }
    if (!choice?.message.content?.trim()) {
      throw new Error("Assistant provider returned no answer.");
    }
    return { kind: "answer", text: choice.message.content };
  };
