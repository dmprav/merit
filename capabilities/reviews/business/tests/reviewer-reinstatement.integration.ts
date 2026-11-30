import { expect } from "vite-plus/test";

import { reviewerTest as it } from "./reviewer-test";

// Disabled accounts cannot access assignments, so reinstating one for a disabled reviewer would
// report the request outstanding while nobody can ever work on it. The email path already refuses.
it("refuses to reinstate an accepted assignment for a reviewer whose account is disabled", async ({
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.manage("cancel");
  await database.client.query("UPDATE app_users SET active = false WHERE id = 'sam'");

  expect(await s.manage("reinstate")).toEqual({
    status: "invalid",
    error: "workspace_membership_required",
  });
});
