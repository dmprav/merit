import { afterEach, expect, vi } from "vite-plus/test";

import type { DatabaseRunner } from "@merit/db";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";
import { aiReviewTest as it } from "@merit/reviews/testing/ai-review";
import { setErrorReporter } from "@merit/telemetry/errors";

import { createAssistantRuntime } from "../src/server/assistant/host.server";
import type { AiProviderConfig } from "../src/server/runtime-config.server";

afterEach(() => {
  vi.unstubAllGlobals();
  setErrorReporter(null);
});

const askOnce = async (runtime: DatabaseRunner, provider: AiProviderConfig) => {
  const { turns } = createAssistantRuntime(
    {
      database: runtime,
      invitationOrigin: "https://merit.test",
      startReviewerMessage: async () => true,
    },
    provider,
  );
  const chat = await turns.create(actor, workspaceSlug);
  const address = [actor, workspaceSlug, chat.id] as const;
  await turns.start(...address, { message: "Say hello." });
  await turns.advance(...address);
  return chat.id;
};

// A reply whose total input count is missing still reports a cache counter. The total is
// unknown, so the receipt must still settle with the known outcome and output usage.
it.for([
  {
    provider: { provider: "openai", apiKey: "test-only", model: "gpt-4.1-mini" },
    reply: {
      model: "gpt-4.1-mini",
      usage: { completion_tokens: 8, prompt_tokens_details: { cached_tokens: 10 } },
      choices: [{ finish_reason: "stop", message: { content: "Hello." } }],
    },
  },
  {
    provider: { provider: "anthropic", apiKey: "test-only", model: "claude-haiku-5-5" },
    reply: {
      model: "claude-haiku-5-5",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "Hello." }],
      usage: { cache_read_input_tokens: 10, output_tokens: 8 },
    },
  },
] as const)(
  "settles a $provider.provider receipt that reports cached input without total input",
  async ({ provider, reply }, { aiReviewSetup, database }) => {
    const { runtime } = await aiReviewSetup();
    setErrorReporter(() => {});
    vi.stubGlobal("fetch", async () => Response.json(reply));

    const chatId = await askOnce(runtime, provider);

    const { rows } = await database.client.query(
      `SELECT outcome, input_tokens, output_tokens FROM ai_provider_attempts
         WHERE conversation_id = $1`,
      [chatId],
    );
    expect(rows).toEqual([{ outcome: "succeeded", input_tokens: null, output_tokens: 8 }]);
  },
);
