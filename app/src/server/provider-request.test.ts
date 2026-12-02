import { afterEach, assert, expect, it, vi } from "vite-plus/test";

import { setErrorReporter, type ErrorReporter } from "@merit/telemetry/errors";

import { observeProviderAttempt, setAiProviderObserver } from "./ai-provider-attempt.server";
import { requestAiProvider } from "./provider-request.server";

const config = { provider: "OpenAI", apiKey: "test-only-private", model: "test-model" } as const;
const elapsedMs: unknown = expect.any(Number);

const identity = {
  organizationId: "workspace",
  attemptId: "attempt",
  conversationId: "chat",
  turnNumber: 1,
  feature: "assistant",
  requestedModel: config.model,
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
  setAiProviderObserver(null);
  setErrorReporter(null);
});

it("settles a 429 exactly once with its bounded retry metadata and unknown usage", async () => {
  const persist = vi.fn(async () => {});
  const attempt = observeProviderAttempt(identity, persist);
  const report = vi.fn<ErrorReporter>();
  const finished = vi.fn();
  const started = vi.fn(() => finished);
  setAiProviderObserver(started);
  setErrorReporter(report);
  const fetch = vi.fn(
    async () =>
      new Response("private response", {
        status: 429,
        headers: {
          "x-request-id": "req_123",
          "retry-after": "120",
        },
      }),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(
    requestAiProvider(config, { messages: ["private input"] }, undefined, attempt),
  ).rejects.toThrow("Provider request failed");
  await attempt.finish("invalid_response");
  expect(fetch).toHaveBeenCalledOnce();
  expect(started).toHaveBeenCalledOnce();
  expect(finished).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      outcome: "http_error",
      requestId: "req_123",
      retryAfterMs: 120000,
      httpStatus: 429,
    }),
  );
  expect(persist).toHaveBeenCalledExactlyOnceWith({
    elapsedMs,
    httpStatus: 429,
    requestId: "req_123",
    retryAfterMs: 120000,
    outcome: "http_error",
  });
  expect(report).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      operation: "assistant.request",
      tags: { provider: "OpenAI", providerOutcome: "http_error", status: 429 },
    }),
  );
  expect(
    JSON.stringify([
      started.mock.calls,
      finished.mock.calls,
      report.mock.calls,
      persist.mock.calls,
    ]),
  ).not.toContain("private");
});

it("retains reported zero and discards malformed optional metadata without losing a valid reply", async () => {
  const persist = vi.fn(async () => {});
  const attempt = observeProviderAttempt(identity, persist);
  vi.stubGlobal("fetch", async () =>
    Response.json(
      {
        model: "untrusted model description",
        usage: {
          prompt_tokens: 0,
          completion_tokens: -1,
          prompt_tokens_details: { cached_tokens: 2 },
        },
      },
      { headers: { "x-request-id": "untrusted long description", "retry-after": "garbage" } },
    ),
  );
  await requestAiProvider(config, {}, undefined, attempt);
  await attempt.finish("succeeded");
  expect(persist).toHaveBeenCalledExactlyOnceWith({
    outcome: "succeeded",
    elapsedMs,
    httpStatus: 200,
    returnedModel: undefined,
    inputTokens: 0,
    outputTokens: undefined,
    cachedInputTokens: undefined,
    retryAfterMs: undefined,
    requestId: undefined,
  });
});

it("keeps a successful response usable if an observer fails", async () => {
  const persist = vi.fn(async () => {});
  const attempt = observeProviderAttempt(identity, persist);
  setAiProviderObserver(() => () => {
    throw new Error("observer failed");
  });
  vi.stubGlobal("fetch", async () => Response.json({ choices: [] }));
  await expect(requestAiProvider(config, {}, undefined, attempt)).resolves.toEqual({
    choices: [],
  });
  await attempt.finish("succeeded");
  expect(persist).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "retries settlement once independently of provider dispatch (ongoing storage failure %s)",
  async (ongoing) => {
    const persist = vi.fn(async () => {});
    persist.mockRejectedValueOnce(new Error("lost commit acknowledgement"));
    if (ongoing) {
      persist.mockRejectedValueOnce(new Error("database down"));
    }
    const attempt = observeProviderAttempt(identity, persist);
    const completed = vi.fn();
    const report = vi.fn<ErrorReporter>();
    setAiProviderObserver(() => completed);
    setErrorReporter(report);
    const fetch = vi.fn(async () => Response.json({ usage: { prompt_tokens: 120 } }));
    vi.stubGlobal("fetch", fetch);
    await requestAiProvider(config, {}, undefined, attempt);
    await Promise.all([attempt.finish("succeeded"), attempt.finish("invalid_response")]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(persist).toHaveBeenCalledTimes(2);
    expect(persist.mock.calls[0]).toEqual(persist.mock.calls[1]);
    expect(completed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ outcome: "succeeded", inputTokens: 120 }),
    );
    expect(report.mock.calls.map(([r]) => r.operation)).toEqual(
      ongoing ? ["aiProvider.settle"] : [],
    );
  },
);

it("retains reported usage on an unsuccessful HTTP response", async () => {
  const persist = vi.fn(async () => {});
  const attempt = observeProviderAttempt(identity, persist);
  setErrorReporter(() => {});
  vi.stubGlobal("fetch", async () =>
    Response.json(
      {
        error: { message: "private rejection" },
        model: "returned-model",
        usage: { prompt_tokens: 80, completion_tokens: 0 },
      },
      { status: 422 },
    ),
  );
  await expect(requestAiProvider(config, {}, undefined, attempt)).rejects.toThrow(
    "Provider request failed",
  );
  expect(persist).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      httpStatus: 422,
      outcome: "http_error",
      returnedModel: "returned-model",
      inputTokens: 80,
      outputTokens: 0,
    }),
  );
  expect(JSON.stringify(persist.mock.calls)).not.toContain("private rejection");
});

it.each(["network_error", "timeout", "cancelled"] as const)(
  "classifies a %s without inventing usage or status",
  async (outcome) => {
    const persist = vi.fn(async () => {});
    const attempt = observeProviderAttempt(identity, persist);
    const cancellation = new AbortController();
    const timeout = new AbortController();
    const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    const report = vi.fn<ErrorReporter>();
    setErrorReporter(report);
    const fetch = vi.fn(async () => {
      if (outcome === "cancelled") {
        cancellation.abort();
      }
      if (outcome === "timeout") {
        timeout.abort(new DOMException("Timeout", "TimeoutError"));
      }
      throw new Error("private provider failure");
    });
    vi.stubGlobal("fetch", fetch);
    try {
      await expect(requestAiProvider(config, {}, cancellation.signal, attempt)).rejects.toThrow();
      expect(persist).toHaveBeenCalledExactlyOnceWith({ outcome, elapsedMs });
      expect(report).toHaveBeenCalledTimes(outcome === "cancelled" ? 0 : 1);
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      timer.mockRestore();
    }
  },
);

it("settles a prepared intent without starting a request when cancellation already won", async () => {
  const persist = vi.fn(async () => {});
  const observer = vi.fn();
  setAiProviderObserver(observer);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(
    requestAiProvider(config, {}, AbortSignal.abort(), observeProviderAttempt(identity, persist)),
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  expect(observer).not.toHaveBeenCalled();
  expect(persist).toHaveBeenCalledExactlyOnceWith({ outcome: "not_sent", elapsedMs: 0 });
});

it("reserves the serialized payload and output limit before sending", async () => {
  const reserve = vi.fn(async () => {});
  const attempt = observeProviderAttempt(identity, async () => {}, reserve);
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    assert(typeof init?.body === "string");
    expect(reserve).toHaveBeenCalledExactlyOnceWith({
      inputBytes: Buffer.byteLength(init.body),
      maxOutputTokens: 256,
    });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetch);
  await requestAiProvider(config, { messages: ["€"] }, undefined, attempt, 256);
  expect(fetch).toHaveBeenCalledOnce();
});

it("keeps a denied reservation or a stop during reservation from dispatching", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const cancellation = new AbortController();
  const reserve = vi
    .fn()
    .mockRejectedValueOnce(new Error("budget"))
    .mockImplementationOnce(async () => cancellation.abort());
  const persist = vi.fn(async () => {});
  await expect(
    requestAiProvider(config, {}, undefined, observeProviderAttempt(identity, persist, reserve)),
  ).rejects.toThrow("budget");
  await expect(
    requestAiProvider(
      config,
      {},
      cancellation.signal,
      observeProviderAttempt(identity, persist, reserve),
    ),
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  expect(persist.mock.calls).toEqual([
    [{ outcome: "not_sent", elapsedMs: 0 }],
    [{ outcome: "not_sent", elapsedMs: 0 }],
  ]);
});
