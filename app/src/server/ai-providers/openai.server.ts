import { z } from "zod";

import {
  assistantDecisionForCalls,
  assistantModelInstructions,
  assistantModelTools,
  type AssistantDecision,
  type AssistantModel,
} from "@merit/assistant/model";
import type { AiReviewer } from "@merit/reviews/domain";

import { openAiHistory } from "../assistant/context.server";
import {
  createProviderTransport,
  providerIdentifier,
  tokenCount,
} from "../provider-request.server";
import type { AiProviderConfig } from "../runtime-config.server";
import { readReviewJson, reviewOutputTokens, reviewPrompt } from "./review-payload.server";

const openAiMetadata = z.object({
  model: z.string().regex(providerIdentifier).optional().catch(undefined),
  usage: z
    .object({
      prompt_tokens: tokenCount,
      completion_tokens: tokenCount,
      prompt_tokens_details: z.object({ cached_tokens: tokenCount }).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});

const readMetadata = (reply: unknown) => {
  const parsed = openAiMetadata.safeParse(reply);
  if (!parsed.success) {
    return;
  }
  const { model, usage } = parsed.data;
  const cached = usage?.prompt_tokens_details?.cached_tokens;
  const cachedInputTokens =
    cached !== undefined && usage?.prompt_tokens !== undefined && cached > usage.prompt_tokens
      ? undefined
      : cached;
  return {
    returnedModel: model,
    inputTokens: usage?.prompt_tokens,
    outputTokens: usage?.completion_tokens,
    cachedInputTokens,
  };
};

const assistantReply = z.object({
  choices: z.tuple([
    z.discriminatedUnion("finish_reason", [
      z.object({
        finish_reason: z.literal("stop"),
        message: z.object({ content: z.string(), tool_calls: z.undefined().optional() }),
      }),
      z.object({
        finish_reason: z.literal("tool_calls"),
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
            .max(32),
        }),
      }),
    ]),
  ]),
});

const readAssistantDecision = (reply: unknown): AssistantDecision => {
  const [choice] = assistantReply.parse(reply).choices;
  if (choice.finish_reason === "tool_calls") {
    return assistantDecisionForCalls(
      choice.message.tool_calls.map(({ function: call }) => ({
        name: call.name,
        args: JSON.parse(call.arguments) as unknown,
      })),
    );
  }
  if (!choice.message.content.trim()) {
    throw new Error("Assistant provider returned no answer.");
  }
  return { kind: "answer", text: choice.message.content };
};

const reviewReply = z.object({
  choices: z.tuple([
    z.object({
      finish_reason: z.literal("stop"),
      message: z.object({ content: z.string().min(1) }),
    }),
  ]),
});

export const createOpenAiProvider = (config: AiProviderConfig) => {
  const request = createProviderTransport(config, {
    url: "https://api.openai.com/v1/chat/completions",
    headers: { Authorization: `Bearer ${config.apiKey}` },
    requestIdHeader: "x-request-id",
    encodeBody: (body, maxOutputTokens) => ({
      ...body,
      store: false,
      max_completion_tokens: maxOutputTokens,
      service_tier: "default",
    }),
    readMetadata,
  });

  const assistant: AssistantModel = async (
    messages,
    tools,
    guidance,
    signal,
    attempt,
    historyWindow,
  ) =>
    readAssistantDecision(
      await request(
        {
          messages: openAiHistory(messages, assistantModelInstructions, guidance, historyWindow),
          tools: assistantModelTools(tools).map(({ name, description, inputSchema }) => ({
            type: "function",
            function: { name, description, parameters: inputSchema },
          })),
        },
        signal,
        attempt,
      ),
    );

  const review: AiReviewer["review"] = async (input) => {
    const { outputSchema, signal, attempt } = input;
    const { system, user } = reviewPrompt(input);
    const reply = await request(
      {
        messages: [{ role: "system", content: system }, user],
        response_format: {
          type: "json_schema",
          json_schema: { name: "ai_review", strict: true, schema: outputSchema },
        },
      },
      signal,
      attempt,
      reviewOutputTokens,
    );
    return readReviewJson(attempt, () => reviewReply.parse(reply).choices[0].message.content);
  };

  return { assistant, review };
};
