import { expect, it } from "vite-plus/test";

import { decisionAuditAction } from "./audit-actions";

it("records the first version and amends every later one", () => {
  expect([1, 2, 3].map(decisionAuditAction)).toEqual([
    "decision.recorded",
    "decision.amended",
    "decision.amended",
  ]);
});
