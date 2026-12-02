import { expect, it } from "vite-plus/test";

import { readCspReportUri } from "./runtime-config.server";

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
