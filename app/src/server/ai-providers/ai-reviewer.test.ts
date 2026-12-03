import { assert, afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { AiProviderId } from "@merit/organizations/domain/provider-attempt";
import {
  aiReviewInstructions,
  aiReviewOutputJsonSchema,
  type AiReviewerRequest,
} from "@merit/reviews/domain";
import { setErrorReporter, type ErrorReport } from "@merit/telemetry/errors";

import { observeProviderAttempt } from "./ai-provider-attempt.server";
import { createAiReviewer } from "./ai-reviewer.server";

let reports: ErrorReport[] = [];

beforeEach(() => {
  reports = [];
  setErrorReporter((report) => reports.push(report));
});
afterEach(() => {
  setErrorReporter(null);
  vi.unstubAllGlobals();
});

const attempt = (provider: AiProviderId = "openai") =>
  observeProviderAttempt(
    {
      organizationId: "workspace",
      attemptId: "attempt",
      runId: "run",
      requestedModel: "merit-test",
      feature: "ai_review",
      provider,
    },
    async () => {},
  );

const request = {
  instructions: aiReviewInstructions,
  outputSchema: aiReviewOutputJsonSchema,
  input: {
    application: {
      title: "Meals",
      applicant: "Kitchen",
      requested: { minorUnits: "10000", currency: "EUR" },
      requestedText: "100.00 EUR",
      projectPeriod: null,
      submittedOn: null,
      answers: [],
    },
    criteria: [
      {
        id: "6ab5c8b6-9ad8-5941-b120-30092274597f",
        title: "Community benefit",
        description: "Who gains",
      },
    ],
  },
} satisfies AiReviewerRequest;

const completion = (content: string, finish = "stop") =>
  Response.json({ choices: [{ finish_reason: finish, message: { content } }] });

it("is unavailable without both a key and a model", () => {
  expect(createAiReviewer({ provider: "openai", apiKey: "", model: "merit-test" })).toBeUndefined();
  expect(createAiReviewer({ provider: "openai", apiKey: "test-only", model: "" })).toBeUndefined();
  expect(
    createAiReviewer({ provider: "openai", apiKey: "test-only", model: "merit-test" }),
  ).toMatchObject({
    provider: "OpenAI",
    model: "merit-test",
  });
});

it("sends one strict structured-output request with storage disabled and returns the parsed reply", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(completion(JSON.stringify({ position: "Defer" })));
  vi.stubGlobal("fetch", fetch);
  const reviewer = createAiReviewer({
    provider: "openai",
    apiKey: "test-only",
    model: "merit-test",
  });
  assert(reviewer);

  await expect(reviewer.review({ ...request, attempt: attempt() })).resolves.toEqual({
    position: "Defer",
  });

  expect(fetch).toHaveBeenCalledOnce();
  const [url, init] = fetch.mock.calls[0] ?? [];
  expect(url).toBe("https://api.openai.com/v1/chat/completions");
  expect(init).toMatchObject({ method: "POST", redirect: "error" });
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  const body = init?.body;
  assert(typeof body === "string");
  expect(JSON.parse(body)).toEqual({
    model: "merit-test",
    store: false,
    service_tier: "default",
    max_completion_tokens: 16384,
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "ai_review",
        strict: true,
        schema: structuredClone(aiReviewOutputJsonSchema),
      },
    },
    messages: [
      {
        role: "system",
        content: `${aiReviewInstructions}\n\nTrusted funding-round criteria, as JSON:\n${JSON.stringify(request.input.criteria)}`,
      },
      { role: "user", content: JSON.stringify(request.input.application) },
    ],
  });
});

it("keeps every review object closed and required within the portable strict-output subset", () => {
  const keywords = [
    "type",
    "description",
    "enum",
    "anyOf",
    "properties",
    "required",
    "additionalProperties",
    "items",
  ];

  const check = (node: boolean | typeof aiReviewOutputJsonSchema) => {
    assert(typeof node === "object");
    expect(keywords).toEqual(expect.arrayContaining(Object.keys(node)));
    if (node.type === "object") {
      assert(node.properties);
      expect(node.additionalProperties).toBe(false);
      expect(node.required).toEqual(Object.keys(node.properties));
      Object.values(node.properties).forEach(check);
    }
    if (node.type === "array") {
      assert(node.items && !Array.isArray(node.items));
      check(node.items);
    }
    node.anyOf?.forEach(check);
  };

  expect(aiReviewOutputJsonSchema.type).toBe("object");
  check(aiReviewOutputJsonSchema);
});

it("fails on a provider error, a truncated reply, a refusal, invalid JSON and an oversized body", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response("down", { status: 503 }))
    .mockResolvedValueOnce(completion("{}", "length"))
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason: "stop", message: { content: null, refusal: "No." } }],
      }),
    )
    .mockResolvedValueOnce(completion("not json secret-reply"))
    .mockResolvedValueOnce(new Response(" ".repeat(1_048_577)));
  vi.stubGlobal("fetch", fetch);
  const reviewer = createAiReviewer({
    provider: "openai",
    apiKey: "test-only",
    model: "merit-test",
  });
  assert(reviewer);
  for (let index = 0; index < 5; index += 1) {
    await expect(reviewer.review({ ...request, attempt: attempt() })).rejects.toThrow();
  }
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(reports).toEqual(
    [
      "http_error",
      "invalid_response",
      "invalid_response",
      "invalid_response",
      "invalid_response",
    ].map((providerOutcome, index) => ({
      surface: "server",
      operation: "aiReview.request",
      errorType: "Error",
      tags: { provider: "OpenAI", providerOutcome, status: index === 0 ? 503 : 200 },
    })),
  );
  expect(JSON.stringify(reports)).not.toMatch(/secret-reply|test-only/);
});

it("abandons the provider request when the run is stopped", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const reviewer = createAiReviewer({
    provider: "openai",
    apiKey: "test-only",
    model: "merit-test",
  });
  assert(reviewer);
  const stop = new AbortController();

  const running = reviewer.review({ ...request, signal: stop.signal, attempt: attempt() });
  stop.abort();

  await expect(running).rejects.toThrow("aborted");
  expect(reports).toEqual([]);
});

it("requests Claude's structured review with the same source material and rejects truncation", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({
        stop_reason: "end_turn",
        content: [{ type: "text", text: '{"criteria":[]}' }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        stop_reason: "max_tokens",
        content: [{ type: "text", text: '{"criteria":[]}' }],
      }),
    );
  vi.stubGlobal("fetch", fetch);
  const reviewer = createAiReviewer({
    provider: "anthropic",
    apiKey: "test-only",
    model: "claude-haiku-5-5",
  });
  assert(reviewer);
  await expect(reviewer.review({ ...request, attempt: attempt("anthropic") })).resolves.toEqual({
    criteria: [],
  });
  const body = fetch.mock.calls[0]?.[1]?.body;
  assert(typeof body === "string");
  expect(JSON.parse(body)).toMatchObject({
    system: expect.stringContaining("Community benefit") as unknown,
    messages: [{ role: "user", content: JSON.stringify(request.input.application) }],
    max_tokens: 16384,
    output_config: { format: { type: "json_schema", schema: aiReviewOutputJsonSchema } },
  });
  await expect(reviewer.review({ ...request, attempt: attempt("anthropic") })).rejects.toThrow();
});
