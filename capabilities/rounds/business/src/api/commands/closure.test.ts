import { expect, it } from "vite-plus/test";

import { roundClosureSummarySchema } from "../../domain/closure";
import { endRoundInput, roundClosureInput } from "./closure";

const round = { workspaceSlug: "alder", publicId: "000000000001" };
const token = "a".repeat(64);

it("binds permanent closure to the token from the manager's preview", () => {
  expect(roundClosureInput.parse(round)).toEqual(round);
  expect(endRoundInput.safeParse(round).success).toBe(false);
  expect(endRoundInput.safeParse({ ...round, expectedToken: "stale" }).success).toBe(false);
  expect(endRoundInput.parse({ ...round, expectedToken: token })).toEqual({
    ...round,
    expectedToken: token,
  });
});

it("preserves unresolved applications and the review count the manager is confirming", () => {
  const summary = {
    token,
    endedAt: null,
    endedBy: null,
    funded: 1,
    declined: 0,
    committed: { currency: "EUR", minorUnits: "100" },
    outstandingReviews: 2,
    conditionsConfirmed: [{ publicId: "000000000003", title: "Walking football" }],
    unresolved: [
      {
        publicId: "000000000002",
        title: "Community kitchen",
        reason: "conditions",
        conditions: "Secure permit",
        decisionRevision: 3,
      },
    ],
  };
  expect(roundClosureSummarySchema.parse(summary)).toEqual(summary);
  expect(roundClosureSummarySchema.safeParse({ ...summary, outstandingReviews: -1 }).success).toBe(
    false,
  );
});
