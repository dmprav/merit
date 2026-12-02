import { expect, it } from "vite-plus/test";

import { readAiProviderConfig, readCspReportUri } from "./runtime-config.server";

it("reads the shared provider settings for the server and worker", () => {
  expect(readAiProviderConfig({})).toEqual({ apiKey: "", model: "" });
  expect(
    readAiProviderConfig({ OPENAI_API_KEY: "test-only", MERIT_AI_MODEL: "merit-test" }),
  ).toEqual({
    apiKey: "test-only",
    model: "merit-test",
  });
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
