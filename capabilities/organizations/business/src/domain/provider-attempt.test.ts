import { expect, it } from "vite-plus/test";

import { providerAttemptFeatures, providerAttemptOutcomes } from "./provider-attempt";

it("keeps historical provider receipts classifiable by feature and terminal outcome", () => {
  expect(new Set(providerAttemptFeatures)).toEqual(new Set(["assistant", "ai_review"]));
  expect(new Set(providerAttemptOutcomes)).toEqual(
    new Set([
      "succeeded",
      "http_error",
      "network_error",
      "timeout",
      "cancelled",
      "invalid_response",
      "invalid_output",
      "criteria_mismatch",
      "unverifiable_citation",
      "amount_exceeds_request",
      "not_sent",
    ]),
  );
});
