import { expect, it } from "vite-plus/test";

import { summarizeRoundDecisions } from "./round-closure";

it("counts allocations once, identifies each outstanding decision or condition, and lists confirmed conditions", () => {
  const base = {
    title: "Application",
    revision: 1,
    conditions: null,
    confirmedAt: null,
    amount: "0",
  };
  const summary = summarizeRoundDecisions([
    { ...base, publicId: "funded", outcome: "Fund", amount: "1200", confirmedAt: new Date() },
    { ...base, publicId: "declined", outcome: "Decline" },
    { ...base, publicId: "no-decision", outcome: null, revision: null, amount: null },
    { ...base, publicId: "deferred", outcome: "Defer" },
    {
      ...base,
      publicId: "pending",
      outcome: "Fund with conditions",
      amount: "3400",
      conditions: "Secure permit",
    },
    {
      ...base,
      publicId: "confirmed",
      outcome: "Fund with conditions",
      amount: "500",
      conditions: "Secure permit",
      title: "Confirmed application",
      confirmedAt: new Date("2026-01-01"),
    },
  ]);
  expect(summary).toEqual({
    funded: 3,
    declined: 1,
    committed: { currency: "EUR", minorUnits: "5100" },
    conditionsConfirmed: [{ publicId: "confirmed", title: "Confirmed application" }],
    unresolved: [
      { publicId: "no-decision", title: "Application", decisionRevision: 0, reason: "undecided" },
      { publicId: "deferred", title: "Application", decisionRevision: 1, reason: "deferred" },
      {
        publicId: "pending",
        title: "Application",
        decisionRevision: 1,
        reason: "conditions",
        conditions: "Secure permit",
      },
    ],
  });
});
