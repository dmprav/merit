import { expect, it } from "vite-plus/test";

import { fromMinorUnits } from "@merit/money";

import type { DecisionContent, DecisionInput } from "./decision";
import { checkDecisionChange } from "./decision-change";

const euros = (amount: number) => fromMinorUnits(BigInt(amount) * 100n);

const current: DecisionContent = {
  outcome: "Fund",
  amount: euros(100),
  conditions: "",
  reason: "Meets the priorities.",
  decidedBy: "Committee",
  decisionDate: "2027-01-10",
};
const ready = { intakeStatus: "ready", requested: euros(100) };
const round = { budget: euros(500), committed: euros(100) };
const recordedAt = "2027-01-11T10:00:00Z";

const check = (
  input: Partial<DecisionInput>,
  overrides: Partial<Parameters<typeof checkDecisionChange>[0]> = {},
) =>
  checkDecisionChange({
    current,
    input: { ...current, changeExplanation: "Reconsidered.", ...input },
    recordedAt,
    recorder: { name: "Dana Reed" },
    applicationVersion: 1,
    application: ready,
    round,
    ...overrides,
  });

it("accepts an explained change the round can cover and reports the new totals", () => {
  expect(check({ amount: euros(200) })).toMatchObject({
    status: "ok",
    decision: { recorder: { name: "Dana Reed" }, recordedAt, applicationVersion: 1 },
    totals: { committed: euros(200), available: euros(300) },
  });
});

it("reports a change the decision rules reject, and one that changes nothing", () => {
  expect(check({ reason: "Another.", changeExplanation: undefined })).toMatchObject({
    status: "invalid",
    issues: [{ code: "change_explanation_required" }],
  });
  expect(check({ changeExplanation: undefined })).toEqual({ status: "unchanged", current });
});

it("holds funding for an unready application and within the round's budget", () => {
  expect(check({ amount: euros(200) }, { application: { ...ready, requested: null } })).toEqual({
    status: "application_not_ready",
  });
  expect(check({ amount: euros(900) })).toMatchObject({
    status: "commitment_rejected",
    rejection: { error: "commitment_exceeds_budget" },
  });
});
