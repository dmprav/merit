import { expect, it } from "vite-plus/test";

import { publication } from "./publication";

it("declares an AI review as an additive, idempotent write that reaches an external provider", () => {
  expect(publication.run_ai_review).toEqual({
    scope: "grants:write",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  });
  expect(publication.read_ai_reviews.annotations.readOnlyHint).toBe(true);
  expect(publication.get_ai_review_run.scope).toBe("workspace:read");
  expect(publication.cancel_ai_review_run.scope).toBe("grants:write");
});
