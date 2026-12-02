import { expect, it } from "vite-plus/test";

import { readAiProviderConfig, readCspReportUri } from "./runtime-config.server";

it("reads the shared provider settings for the server and worker", () => {
  expect(readAiProviderConfig({})).toMatchObject({ provider: "Anthropic", apiKey: "" });
  expect(
    readAiProviderConfig({ OPENAI_API_KEY: "test-only", MERIT_AI_MODEL: "merit-test" }),
  ).toEqual({
    provider: "OpenAI",
    apiKey: "test-only",
    model: "merit-test",
  });
});

it("defaults both features to Haiku and routes their keys and models independently", () => {
  const keys = { ANTHROPIC_API_KEY: "claude-key", OPENAI_API_KEY: "openai-key" };
  for (const feature of ["assistant", "ai_review"] as const) {
    expect(readAiProviderConfig(keys, feature)).toEqual({
      provider: "Anthropic",
      apiKey: "claude-key",
      model: "claude-haiku-5-5",
    });
  }
  const split = { ...keys, MERIT_AI_REVIEW_PROVIDER: "openai", MERIT_AI_REVIEW_MODEL: "gpt-4.1" };
  expect(readAiProviderConfig(split, "ai_review")).toEqual({
    provider: "OpenAI",
    apiKey: "openai-key",
    model: "gpt-4.1",
  });
  expect(readAiProviderConfig(split, "assistant")).toEqual(readAiProviderConfig(keys));
  expect(readAiProviderConfig({ ...split, OPENAI_API_KEY: undefined }, "ai_review").apiKey).toBe(
    "",
  );
  expect(() => readAiProviderConfig({ MERIT_AI_CHAT_PROVIDER: "typo" })).toThrow(
    "anthropic or openai",
  );
});

it("reads an https CSP report URL and ignores a blank one", () => {
  expect(readCspReportUri({})).toBeUndefined();
  expect(readCspReportUri({ MERIT_CSP_REPORT_URI: "  " })).toBeUndefined();
  expect(readCspReportUri({ MERIT_CSP_REPORT_URI: "https://csp.merit.example/report" })).toBe(
    "https://csp.merit.example/report",
  );
});

it("rejects a CSP report URL that is not https", () => {
  expect(() =>
    readCspReportUri({ MERIT_CSP_REPORT_URI: "http://csp.merit.example/report" }),
  ).toThrow("MERIT_CSP_REPORT_URI must be an https URL.");
});
