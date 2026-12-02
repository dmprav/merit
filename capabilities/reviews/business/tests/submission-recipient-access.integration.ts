import { expect } from "vite-plus/test";

import { actor } from "@merit/organizations/testing/workspace";

import { reviewerTest as it } from "./reviewer-test";

// The submission notice names the application, applicant and reviewer. A manager removed
// from the workspace after inviting the reviewer no longer holds work_on_grants there.
it("does not email a submission notice to a requesting manager who has left the workspace", async ({
  database,
  reviewerScenario: s,
}) => {
  expect(await s.respond("accept")).toMatchObject({ status: "ok" });
  expect(await s.save()).toMatchObject({ status: "ok" });
  const managerEmail = s.messages.find((message) => message.kind === "invitation")?.managerEmail;
  expect(managerEmail).toBeTruthy();

  await database.client.query(
    "DELETE FROM memberships WHERE organization_id = 'alder' AND user_id = $1",
    [actor.userId],
  );
  expect(await s.submit()).toMatchObject({ status: "ok" });

  expect(
    s.messages.filter((message) => message.kind === "submission" && message.to === managerEmail),
  ).toEqual([]);
});
