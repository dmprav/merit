import { z } from "zod";

import {
  assistantDecisionForCalls,
  assistantModelInstructions,
  assistantModelTools,
  type AssistantDecision,
  type AssistantModel,
} from "@merit/assistant/model";
import { providerModelFamily } from "@merit/organizations/domain/provider-attempt";
import type { AiReviewer } from "@merit/reviews/domain";

import { anthropicHistory } from "../assistant/context.server";
import type { AiProviderConfig } from "../runtime-config.server";
import {
  createProviderTransport,
  providerIdentifier,
  receiptCount,
  tokenCount,
} from "./provider-request.server";
import { readReviewJson, reviewOutputTokens, reviewPrompt } from "./review-payload.server";

const anthropicMetadata = z.object({
  model: z.string().regex(providerIdentifier).optional().catch(undefined),
  usage: z
    .object({
      input_tokens: tokenCount,
      inference_geo: z.enum(["us", "global"]).optional().catch(undefined),
      cache_creation_input_tokens: receiptCount.nullable(),
      cache_read_input_tokens: receiptCount.nullable(),
      output_tokens: tokenCount,
    })
    .optional()
    .catch(undefined),
});

const readMetadata = (reply: unknown) => {
  const parsed = anthropicMetadata.safeParse(reply);
  if (!parsed.success) {
    return;
  }
  const { model, usage } = parsed.data;
  const total =
    usage?.input_tokens === undefined
      ? undefined
      : usage.input_tokens +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0);
  return {
    returnedModel: model,
    inputTokens: total === undefined || total > 2_147_483_647 ? undefined : total,
    cachedInputTokens: usage?.cache_read_input_tokens ?? undefined,
    ...(usage?.inference_geo && { inferenceGeo: usage.inference_geo }),
    outputTokens: usage?.output_tokens,
  };
};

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

const readAssistantDecision = (reply: unknown): AssistantDecision => {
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

const reviewReply = z.object({
  stop_reason: z.literal("end_turn"),
  content: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string().min(1) }),
      z.object({ type: z.enum(["thinking", "redacted_thinking"]) }),
    ]),
  ),
});

export const createAnthropicProvider = (config: AiProviderConfig) => {
  const request = createProviderTransport(config, {
    url: "https://api.anthropic.com/v1/messages",
    headers: {
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
      ...(config.anthropicWorkspaceId && { "anthropic-workspace-id": config.anthropicWorkspaceId }),
    },
    requestIdHeader: "request-id",
    encodeBody: (body, maxOutputTokens) => ({
      ...body,
      max_tokens: maxOutputTokens,
      service_tier: "standard_only",
    }),
    readMetadata,
  });
  // Merit reconstructs tool history from durable receipts and cannot replay signed thinking blocks.
  const disableThinking = providerModelFamily(config.model) === "claude-haiku-5-5";

  const assistant: AssistantModel = async ({
    messages,
    tools,
    guidance,
    signal,
    attempt,
    historyWindow,
  }) =>
    readAssistantDecision(
      await request(
        {
          ...anthropicHistory(messages, assistantModelInstructions, guidance, historyWindow),
          ...(disableThinking && { thinking: { type: "disabled" } }),
          tools: assistantModelTools(tools).map(({ name, description, inputSchema }) => ({
            name,
            description,
            input_schema: inputSchema,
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
        system,
        messages: [user],
        output_config: { format: { type: "json_schema", schema: outputSchema } },
      },
      signal,
      attempt,
      reviewOutputTokens,
    );
    return readReviewJson(attempt, () =>
      reviewReply
        .parse(reply)
        .content.filter((block) => block.type === "text")
        .map((block) => block.text)
        .join(""),
    );
  };

  return { assistant, review };
};
