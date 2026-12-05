import { randomUUID } from "node:crypto";

import { expect } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { actor } from "@merit/organizations/testing/workspace";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { saveApplicationReview } from "@merit/reviews/server";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import { assessmentContent } from "./assessment-test";
import { reviewerTest as it } from "./reviewer-test";

it("never accepts a reviewer amendment that a manager follow-up already hides", async ({
  database,
  db,
  reviewerScenario: s,
}) => {
  await s.respond("accept");
  await s.save();
  expect(await s.submit()).toMatchObject({ status: "ok" });
  const [state] = (
    await database.client.query<{ revision: number }>(
      "SELECT revision FROM review_states WHERE case_id = (SELECT case_id FROM assessments WHERE id = $1)",
      [s.assignmentId],
    )
  ).rows;

  // A manager records a later judgment received offline as a follow-up to the reviewer's submission.
  const followUp = randomUUID();
  await saveApplicationReview(db, actor, {
    ...s.address,
    expectedRevision: reviewRevisionSchema.parse(state?.revision),
    expectedApplicationVersion: materialVersionSchema.parse(1),
    expectedCriteriaVersion: criteriaVersionSchema.parse(1),
    change: {
      action: "record",
      id: followUp,
      contactId: s.contactId,
      previousId: s.assignmentId,
      requestId: null,
      content: assessmentContent(),
    },
  });

  // The reviewer then amends their own authenticated submission.
  await s.save("Amended independent reasoning", "Corrected interpretation");
  const amended = await s.submit();

  const current = (
    await database.client.query<{ id: string }>(
      `SELECT a.id FROM assessments a
       WHERE a.contact_id = $1
         AND NOT EXISTS (SELECT 1 FROM assessments r WHERE r.case_id = a.case_id AND r.previous_id = a.id)`,
      [s.contactId],
    )
  ).rows.map(({ id }) => id);

  // Either Merit refuses one of the two writes, or the accepted amendment is the reviewer's
  // current judgment. Accepting both leaves the amendment hidden behind the manager's record.
  expect(amended.status === "ok" ? { current, hidden: current.includes(followUp) } : null).toEqual(
    amended.status === "ok" ? { current: [s.assignmentId], hidden: false } : null,
  );
});
