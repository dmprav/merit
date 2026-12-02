import { z } from "zod";

import type { AiReviewer } from "@merit/reviews/domain";

import { requestAiProvider } from "./provider-request.server";
import type { AiProviderConfig } from "./runtime-config.server";

const completion = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.literal("stop"),
        message: z.object({ content: z.string().min(1) }),
      }),
    )
    .length(1),
});

const anthropicCompletion = z.object({
  stop_reason: z.literal("end_turn"),
  content: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string().min(1) }),
      z.object({ type: z.enum(["thinking", "redacted_thinking"]) }),
    ]),
  ),
});

/** The caller verifies the returned review against the pinned application and criteria. */
export const createAiReviewer = (config: AiProviderConfig): AiReviewer | undefined => {
  if (!config.apiKey || !config.model) {
    return undefined;
  }
  return {
    provider: config.provider,
    model: config.model,
    review: async ({ instructions, input, outputSchema, signal, attempt }) => {
      const system = `${instructions}\n\nTrusted funding-round criteria, as JSON:\n${JSON.stringify(input.criteria)}`;
      const user = { role: "user", content: JSON.stringify(input.application) };
      const body =
        config.provider === "Anthropic"
          ? {
              system,
              messages: [user],
              output_config: { format: { type: "json_schema", schema: outputSchema } },
            }
          : {
              messages: [{ role: "system", content: system }, user],
              response_format: {
                type: "json_schema",
                json_schema: { name: "ai_review", strict: true, schema: outputSchema },
              },
            };
      const reply = await requestAiProvider(config, body, signal, attempt, 16384);
      try {
        const text =
          config.provider === "Anthropic"
            ? anthropicCompletion
                .parse(reply)
                .content.filter((block) => block.type === "text")
                .map((block) => block.text)
                .join("")
            : completion.parse(reply).choices[0]?.message.content;
        const parsed: unknown = JSON.parse(text ?? "");
        return parsed;
      } catch (error) {
        await attempt?.finish("invalid_response");
        throw error;
      }
    },
  };
};
