import { expect } from "vite-plus/test";

import { reviewerTest as it } from "./reviewer-test";

it("keeps the reviewer as the closer of a received request when a manager clears a later conflict", async ({
  database,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  await s.submit();
  const closer = "SELECT status, closed_by_user_id, closed_by_name FROM review_requests WHERE id = $1";
  const received = (await database.client.query(closer, [s.requestId])).rows;
  expect(received).toEqual([
    { status: "received", closed_by_user_id: "sam", closed_by_name: "Sam Morgan" },
  ]);

  await s.respond("report_conflict", "A new relationship has emerged");
  await s.manage("clear_conflict", "Relationship assessed; reviewer can proceed");

  expect((await database.client.query(closer, [s.requestId])).rows).toEqual(received);
});
