import { expect } from "vite-plus/test";

import { reviewerTest as it } from "./reviewer-test";

it("keeps a cleared conflict awaiting acceptance after the manager ends and reinstates access", async ({
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.respond("report_conflict", "Applicant is a former colleague");
  expect(await s.manage("clear_conflict", "Relationship assessed")).toMatchObject({
    status: "ok",
    value: { status: "invited" },
  });

  await s.manage("cancel");
  await s.manage("reinstate");

  // The workflow requires the reviewer to accept again after a conflict is cleared.
  expect((await s.read()).assignment).toMatchObject({ status: "invited" });
  expect((await s.read()).work).not.toEqual({ available: true });
});
