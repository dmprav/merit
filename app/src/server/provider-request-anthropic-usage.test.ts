import { afterEach, expect, it, vi } from "vite-plus/test";

import { observeProviderAttempt } from "./ai-provider-attempt.server";
import { requestAiProvider } from "./provider-request.server";

const config = {
  provider: "Anthropic",
  apiKey: "test-only-private",
  model: "claude-haiku-5-5",
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps Claude token usage when the reply reports null cache counters", async () => {
  const persist = vi.fn(async () => {});
  const attempt = observeProviderAttempt(
    {
      organizationId: "workspace",
      attemptId: "attempt",
      conversationId: "chat",
      turnNumber: 1,
      feature: "assistant",
      provider: "anthropic",
      requestedModel: config.model,
    },
    persist,
  );
  vi.stubGlobal("fetch", async () =>
    Response.json({
      model: "claude-haiku-5-5",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "Hi" }],
      // The Messages API documents both cache counters as integer | null.
      usage: {
        input_tokens: 40,
        output_tokens: 8,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
      },
    }),
  );
  await requestAiProvider(config, {}, undefined, attempt);
  await attempt.finish("succeeded");
  expect(persist).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      outcome: "succeeded",
      returnedModel: "claude-haiku-5-5",
      inputTokens: 40,
      outputTokens: 8,
    }),
  );
});
