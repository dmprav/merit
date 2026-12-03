import { expect, it } from "vite-plus/test";

import { readAiProviderConfig, readCspReportUri } from "./runtime-config.server";

it("reads the shared provider settings for the server and worker", () => {
  expect(readAiProviderConfig({})).toMatchObject({ provider: "anthropic", apiKey: "" });
  expect(
    readAiProviderConfig({ OPENAI_API_KEY: "test-only", MERIT_AI_MODEL: "merit-test" }),
  ).toEqual({
    provider: "openai",
    apiKey: "test-only",
    model: "merit-test",
  });
});

it("chooses the default provider using trimmed credentials", () => {
  expect(
    readAiProviderConfig({ MERIT_ANTHROPIC_API_KEY: " ", OPENAI_API_KEY: " openai " }),
  ).toMatchObject({ provider: "openai", apiKey: "openai" });
  expect(readAiProviderConfig({ OPENAI_API_KEY: " " })).toMatchObject({
    provider: "anthropic",
    apiKey: "",
  });
});

it("keeps the Claude Code credential separate from both Merit features", () => {
  const shell = { ANTHROPIC_API_KEY: "cli-only", ANTHROPIC_WORKSPACE_ID: "cli-workspace" };
  for (const feature of ["assistant", "ai_review"] as const) {
    expect(readAiProviderConfig(shell, feature)).toMatchObject({
      provider: "anthropic",
      apiKey: "",
      anthropicWorkspaceId: undefined,
    });
    expect(readAiProviderConfig({ ...shell, OPENAI_API_KEY: "openai-key" }, feature).provider).toBe(
      "openai",
    );
    expect(
      readAiProviderConfig(
        {
          ...shell,
          MERIT_ANTHROPIC_API_KEY: "merit-only",
          MERIT_ANTHROPIC_WORKSPACE_ID: "merit-workspace",
        },
        feature,
      ),
    ).toMatchObject({ apiKey: "merit-only", anthropicWorkspaceId: "merit-workspace" });
  }
});

it("defaults both features to Haiku and routes their keys and models independently", () => {
  const keys = { MERIT_ANTHROPIC_API_KEY: "claude-key", OPENAI_API_KEY: "openai-key" };
  for (const feature of ["assistant", "ai_review"] as const) {
    expect(readAiProviderConfig(keys, feature)).toEqual({
      provider: "anthropic",
      apiKey: "claude-key",
      model: "claude-haiku-5-5",
    });
  }
  const split = { ...keys, MERIT_AI_REVIEW_PROVIDER: "openai", MERIT_AI_REVIEW_MODEL: "gpt-4.1" };
  expect(readAiProviderConfig(split, "ai_review")).toEqual({
    provider: "openai",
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
