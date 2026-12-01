import { sql } from "drizzle-orm";
import { expect } from "vite-plus/test";

import { withDatabase } from "@merit/db";
import { actor } from "@merit/organizations/testing/workspace";

import { reviewerTest as it, sam } from "./reviewer-test";

const scopedRows = async (
  runtimeUrl: string,
  scope: { kind: string; userId: string; assignmentId?: string; slug?: string },
  statement: string,
) =>
  withDatabase(runtimeUrl, (db) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('merit.scope', ${JSON.stringify(scope)}, true)`);
      return (await tx.execute(sql.raw(statement))).rows;
    }),
  );

it("keeps an assignment scope on that reviewer and hides drafts from the manager", async ({
  database,
  runtimeUrl,
  reviewerScenario: s,
}) => {
  await database.client.query(
    `INSERT INTO memberships (organization_id, user_id, email, role)
     VALUES ('alder', 'other', 'other@example.test', 'program_manager')`,
  );
  await database.client.query("BEGIN");
  try {
    await database.client.query(
      `INSERT INTO funding_rounds (id, organization_id, manager_name, title, purpose, snapshot_date, decision_status)
       VALUES ('other-round', 'alder', 'Dana Reed', 'Other round', 'Separate work', '2026-01-01', 'Open')`,
    );
    await database.client.query(
      "INSERT INTO criteria_versions (round_id, version) VALUES ('other-round', 1)",
    );
    await database.client.query("COMMIT");
  } catch (error) {
    await database.client.query("ROLLBACK");
    throw error;
  }
  const assignment = {
    kind: "assignment" as const,
    userId: sam.userId,
    assignmentId: s.assignmentId,
  };
  const [owned] = (
    await database.client.query<{ case_id: string }>(
      "SELECT case_id FROM review_assignments WHERE id = $1",
      [s.assignmentId],
    )
  ).rows;

  expect(
    await scopedRows(
      runtimeUrl,
      { kind: "assignment", userId: "other", assignmentId: s.assignmentId },
      "select id from application_cases",
    ),
  ).toEqual([]);

  expect(
    (await scopedRows(runtimeUrl, assignment, "select id from application_cases")).map(
      (row) => row.id,
    ),
  ).toEqual([owned?.case_id]);
  expect(
    (await scopedRows(runtimeUrl, assignment, "select id from funding_rounds")).map(
      (row) => row.id,
    ),
  ).not.toContain("other-round");
  expect(await scopedRows(runtimeUrl, assignment, "select id from contacts")).toEqual([]);
  expect(
    await scopedRows(runtimeUrl, assignment, "select assignment_id from reviewer_drafts"),
  ).toHaveLength(1);
  await database.client.query(
    `INSERT INTO reviewer_draft_observations (assignment_id, position, criterion, text)
     VALUES ($1, 0, 'Need', 'Private note')`,
    [s.assignmentId],
  );
  expect(
    await scopedRows(
      runtimeUrl,
      assignment,
      "select assignment_id from reviewer_draft_observations",
    ),
  ).toEqual([{ assignment_id: s.assignmentId }]);

  const manager = {
    kind: "assignment" as const,
    userId: actor.userId,
    assignmentId: s.assignmentId,
  };
  expect(await scopedRows(runtimeUrl, manager, "select id from application_cases")).toHaveLength(1);
  expect(
    await scopedRows(runtimeUrl, manager, "select assignment_id from reviewer_drafts"),
  ).toEqual([]);
  expect(
    await scopedRows(runtimeUrl, manager, "select assignment_id from reviewer_draft_observations"),
  ).toEqual([]);
  const workspace = { kind: "workspace" as const, userId: actor.userId, slug: "alder" };
  expect(
    await scopedRows(runtimeUrl, workspace, "select assignment_id from reviewer_drafts"),
  ).toEqual([]);
  expect(
    await scopedRows(
      runtimeUrl,
      workspace,
      "select assignment_id from reviewer_draft_observations",
    ),
  ).toEqual([]);

  await scopedRows(
    runtimeUrl,
    assignment,
    "update funding_rounds set title = 'Changed' where id = 'other-round'",
  );
  const unchanged = await database.client.query<{ title: string }>(
    "SELECT title FROM funding_rounds WHERE id = 'other-round'",
  );
  expect(unchanged.rows).toEqual([{ title: "Other round" }]);
});
