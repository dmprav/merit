import { expect, it } from "vite-plus/test";

import { ProviderSpendLimitError } from "./provider-attempt";
import { reserveCostMicros, settledCostMicros } from "./provider-spend";

const haiku = { provider: "anthropic", requestedModel: "claude-haiku-5-5" } as const;

it("reserves the maximum output and crosses to long-prompt pricing before dispatch", () => {
  expect(reserveCostMicros(haiku, { inputBytes: 91_808, maxOutputTokens: 100 })).toBe(11_055);
  expect(reserveCostMicros(haiku, { inputBytes: 91_809, maxOutputTokens: 100 })).toBe(55_276);
});

it("settles known usage and preserves the reservation when a dispatched request has missing usage", () => {
  const result = { outcome: "invalid_response", elapsedMs: 42, inputTokens: 23 } as const;
  expect(settledCostMicros(haiku, { ...result, outputTokens: 3 })).toBe(5);
  expect(settledCostMicros(haiku, result)).toBeNull();
  expect(settledCostMicros(haiku, { outcome: "not_sent", elapsedMs: 0 })).toBe(0);
});

it("prices only known provider-model combinations", () => {
  const complete = {
    outcome: "succeeded",
    elapsedMs: 42,
    inputTokens: 4,
    outputTokens: 2,
  } as const;
  expect(
    settledCostMicros({ provider: "openai", requestedModel: "gpt-4.1-2025-04-14" }, complete),
  ).toBe(24);
  expect(() =>
    reserveCostMicros(
      { ...haiku, requestedModel: "unknown" },
      { inputBytes: 500, maxOutputTokens: 200 },
    ),
  ).toThrow(/spending rate/);
});

it("distinguishes a permanent size refusal from a temporary spending window", () => {
  expect(new ProviderSpendLimitError().message).toContain("smaller request");
  const retryAt = "2026-12-03T08:30:00.000Z";
  expect(new ProviderSpendLimitError(retryAt)).toMatchObject({
    retryAt,
    message: "Merit AI has reached its spending limit.",
  });
});

it.each([
  ["anthropic", "claude-sonnet-5-5", 400, 1_980],
  ["openai", "gpt-4.1-mini", 400, 320],
  ["openai", "gpt-5.4", 272_000, 681_500],
  ["openai", "gpt-5.4", 272_001, 1_362_255],
] as const)(
  "prices %s %s at the applicable input tier",
  (provider, requestedModel, inputTokens, expected) => {
    expect(
      settledCostMicros(
        { provider, requestedModel },
        { outcome: "succeeded", elapsedMs: 1, inputTokens, outputTokens: 100 },
      ),
    ).toBe(expected);
  },
);

it("refuses invalid reservation bounds and leaves malformed usage for receipt validation", () => {
  expect(() => reserveCostMicros(haiku, { inputBytes: 100, maxOutputTokens: -1 })).toThrow(
    /token bound/,
  );
  const model = { provider: "openai", requestedModel: "gpt-4.1" } as const;
  const failed = { outcome: "invalid_response", elapsedMs: 1 } as const;
  expect(settledCostMicros(model, { ...failed, inputTokens: 1, outputTokens: -1 })).toBeNull();
  expect(settledCostMicros(model, { ...failed, inputTokens: -1, outputTokens: 1 })).toBeNull();
  expect(settledCostMicros(model, { ...failed, outputTokens: 1 })).toBeNull();
  expect(settledCostMicros(model, { ...failed, inputTokens: 1, outputTokens: 1 })).toBe(10);
});

it("settles explicitly global Claude usage at base rates and US usage at regional rates", () => {
  const result = {
    outcome: "succeeded",
    elapsedMs: 1,
    inputTokens: 500,
    outputTokens: 100,
  } as const;
  expect(settledCostMicros(haiku, { ...result, inferenceGeo: "global" })).toBe(100);
  expect(settledCostMicros(haiku, { ...result, inferenceGeo: "us" })).toBe(110);
});
