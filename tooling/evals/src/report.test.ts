import { expect, test } from "vite-plus/test";

import { remainingTrials, validateCohort } from "./report";

const plan = { selected: ["invitation", "follow-up"], trials: 2 };

test("finds missing trials by case and trial number even when saved out of order", () => {
  const progress = {
    ...plan,
    results: [
      { id: "follow-up", trial: 1 },
      { id: "invitation", trial: 2 },
    ],
  };
  expect(remainingTrials(progress)).toEqual([
    { id: "invitation", trial: 1 },
    { id: "follow-up", trial: 2 },
  ]);
  expect(() => validateCohort({ ...progress, complete: false }, "checkpoint")).not.toThrow();
  expect(() => validateCohort({ ...progress, complete: true }, "report")).toThrow("trial count");
});

test.each([
  [
    { id: "invitation", trial: 1 },
    { id: "invitation", trial: 1 },
  ],
  [{ id: "invitation", trial: 3 }],
  [{ id: "unexpected", trial: 1 }],
])("rejects trials outside the planned cohort", (...results) => {
  expect(() => validateCohort({ ...plan, complete: false, results }, "checkpoint")).toThrow(
    "trial count",
  );
});
