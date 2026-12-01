import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { expect } from "vite-plus/test";

import { withDatabase } from "@merit/db";
import { actor } from "@merit/organizations/testing/workspace";

import { reviewerTest, sam } from "./reviewer-test";

const scoped = async (
  runtimeUrl: string,
  scope: { kind: string; userId: string; assignmentId?: string; slug?: string },
  statement: string,
) =>
  withDatabase(runtimeUrl, (db) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('merit.scope', ${JSON.stringify(scope)}, true)`);
      return tx.execute(sql.raw(statement));
    }),
  );

const rows = async (
  runtimeUrl: string,
  scope: { kind: string; userId: string; assignmentId?: string; slug?: string },
  statement: string,
) => (await scoped(runtimeUrl, scope, statement)).rows;

const it = reviewerTest.extend("separatedRound", async ({ database, reviewerScenario: s }) => {
  await database.client.query(
    `INSERT INTO memberships (organization_id, user_id, email, role)
     VALUES ('alder', 'other', 'other@example.test', 'program_manager')
     ON CONFLICT ON CONSTRAINT memberships_pkey DO NOTHING`,
  );
  const existing = await database.client.query(
    "SELECT 1 FROM funding_rounds WHERE id = 'other-round'",
  );
  if (existing.rowCount === 0) {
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
  }
  const [owned] = (
    await database.client.query<{ case_id: string; round_id: string }>(
      `SELECT a.case_id, c.round_id
       FROM review_assignments a
       JOIN application_cases c ON c.id = a.case_id
       WHERE a.id = $1`,
      [s.assignmentId],
    )
  ).rows;
  return { assignmentId: s.assignmentId, caseId: owned?.case_id, roundId: owned?.round_id };
});

const reviewerScope = (assignmentId: string) => ({
  kind: "assignment" as const,
  userId: sam.userId,
  assignmentId,
});

it("hides the organization from another member's assignment scope", async ({
  runtimeUrl,
  separatedRound,
}) => {
  expect(
    await rows(
      runtimeUrl,
      { kind: "assignment", userId: "other", assignmentId: separatedRound.assignmentId },
      "select id from application_cases",
    ),
  ).toEqual([]);
});

it("shows the reviewer that assignment's case and draft", async ({
  database,
  runtimeUrl,
  separatedRound,
}) => {
  const scope = reviewerScope(separatedRound.assignmentId);
  await database.client.query(
    `INSERT INTO reviewer_draft_observations (assignment_id, position, criterion, text)
     VALUES ($1, 0, 'Need', 'Private note')
     ON CONFLICT ON CONSTRAINT reviewer_draft_observations_assignment_id_position_pk DO NOTHING`,
    [separatedRound.assignmentId],
  );

  expect(
    (await rows(runtimeUrl, scope, "select id from application_cases")).map((row) => row.id),
  ).toEqual([separatedRound.caseId]);
  expect(
    (await rows(runtimeUrl, scope, "select id from funding_rounds")).map((row) => row.id),
  ).not.toContain("other-round");
  expect(await rows(runtimeUrl, scope, "select id from contacts")).toEqual([]);
  expect(await rows(runtimeUrl, scope, "select assignment_id from reviewer_drafts")).toEqual([
    { assignment_id: separatedRound.assignmentId },
  ]);
  expect(
    await rows(runtimeUrl, scope, "select assignment_id from reviewer_draft_observations"),
  ).toEqual([{ assignment_id: separatedRound.assignmentId }]);
});

it("hides draft content from the manager and the workspace", async ({
  database,
  runtimeUrl,
  separatedRound,
}) => {
  await database.client.query(
    `INSERT INTO reviewer_draft_observations (assignment_id, position, criterion, text)
     VALUES ($1, 0, 'Need', 'Private note')
     ON CONFLICT ON CONSTRAINT reviewer_draft_observations_assignment_id_position_pk DO NOTHING`,
    [separatedRound.assignmentId],
  );
  const manager = {
    kind: "assignment" as const,
    userId: actor.userId,
    assignmentId: separatedRound.assignmentId,
  };
  const workspace = { kind: "workspace" as const, userId: actor.userId, slug: "alder" };

  expect(await rows(runtimeUrl, manager, "select id from application_cases")).toHaveLength(1);
  expect(await rows(runtimeUrl, manager, "select assignment_id from reviewer_drafts")).toEqual([]);
  expect(
    await rows(runtimeUrl, manager, "select assignment_id from reviewer_draft_observations"),
  ).toEqual([]);
  expect(await rows(runtimeUrl, workspace, "select assignment_id from reviewer_drafts")).toEqual(
    [],
  );
  expect(
    await rows(runtimeUrl, workspace, "select assignment_id from reviewer_draft_observations"),
  ).toEqual([]);
});

it("does not change another round from the assignment scope", async ({
  database,
  runtimeUrl,
  separatedRound,
}) => {
  const scope = reviewerScope(separatedRound.assignmentId);
  const blocked = await scoped(
    runtimeUrl,
    scope,
    "update funding_rounds set title = 'Changed' where id = 'other-round'",
  );
  const owned = await scoped(
    runtimeUrl,
    scope,
    `update funding_rounds set title = 'Locked round' where id = '${separatedRound.roundId}'`,
  );

  expect(blocked.rowCount).toBe(0);
  expect(owned.rowCount).toBe(1);
  const titles = await database.client.query<{ id: string; title: string }>(
    "SELECT id, title FROM funding_rounds WHERE id IN ('other-round', $1)",
    [separatedRound.roundId],
  );
  expect(Object.fromEntries(titles.rows.map((row) => [row.id, row.title]))).toEqual({
    "other-round": "Other round",
    [separatedRound.roundId ?? ""]: "Locked round",
  });
});

it("hides evidence and criteria after access ends but keeps the assignment shell", async ({
  runtimeUrl,
  separatedRound,
  reviewerScenario,
}) => {
  expect(await reviewerScenario.respond("accept")).toMatchObject({ status: "ok" });
  const scope = reviewerScope(separatedRound.assignmentId);
  const caseId = separatedRound.caseId ?? "";
  const roundId = separatedRound.roundId ?? "";
  expect(
    await rows(
      runtimeUrl,
      scope,
      `select case_id from material_version_answers where case_id = '${caseId}'`,
    ),
  ).not.toEqual([]);
  expect(
    await rows(
      runtimeUrl,
      scope,
      `select round_id from criteria_versions where round_id = '${roundId}'`,
    ),
  ).not.toEqual([]);

  expect(await reviewerScenario.manage("cancel", "Access ended")).toMatchObject({ status: "ok" });

  expect(
    await rows(
      runtimeUrl,
      scope,
      `select case_id from material_version_answers where case_id = '${caseId}'`,
    ),
  ).toEqual([]);
  expect(
    await rows(
      runtimeUrl,
      scope,
      `select case_id from material_version_evidence where case_id = '${caseId}'`,
    ),
  ).toEqual([]);
  expect(
    await rows(
      runtimeUrl,
      scope,
      `select round_id from criteria_versions where round_id = '${roundId}'`,
    ),
  ).toEqual([]);
  expect(
    await rows(
      runtimeUrl,
      scope,
      `select round_id from criteria_version_items where round_id = '${roundId}'`,
    ),
  ).toEqual([]);
  expect(
    (await rows(runtimeUrl, scope, "select id from application_cases")).map((row) => row.id),
  ).toEqual([caseId]);
  expect(
    await rows(
      runtimeUrl,
      scope,
      `select title from material_versions where case_id = '${caseId}'`,
    ),
  ).not.toEqual([]);
  expect((await reviewerScenario.read()).material).toBeNull();
});

it("hides another assignment's draft from this assignment scope", async ({
  database,
  runtimeUrl,
  separatedRound,
}) => {
  const sibling = randomUUID();
  const requestId = randomUUID();
  await database.client.query(
    `INSERT INTO review_requests (
       organization_id, case_id, id, contact_id, reviewer, material_version, criteria_round_id,
       criteria_version, status, position
     )
     SELECT organization_id, case_id, $2, contact_id, reviewer, material_version, criteria_round_id,
       criteria_version, 'cancelled', position + 1
     FROM review_requests
     WHERE id = (SELECT request_id FROM review_assignments WHERE id = $1)`,
    [separatedRound.assignmentId, requestId],
  );
  await database.client.query(
    `INSERT INTO review_assignments (
       id, organization_id, case_id, request_id, email, reviewer_user_id, membership_id,
       manager_user_id, manager_name, manager_email, due_date, status, revision, accepted_at,
       conflict, expires_at
     )
     SELECT $2, organization_id, case_id, $3, email, reviewer_user_id, membership_id,
       manager_user_id, manager_name, manager_email, due_date, status, revision, accepted_at,
       conflict, expires_at
     FROM review_assignments WHERE id = $1`,
    [separatedRound.assignmentId, sibling, requestId],
  );
  await database.client.query(
    `INSERT INTO reviewer_drafts (assignment_id, reasoning) VALUES ($1, 'Sibling note')`,
    [sibling],
  );
  const scope = reviewerScope(separatedRound.assignmentId);

  expect(await rows(runtimeUrl, scope, "select assignment_id from reviewer_drafts")).toEqual([
    { assignment_id: separatedRound.assignmentId },
  ]);
  expect(
    await rows(
      runtimeUrl,
      { kind: "workspace", userId: sam.userId, slug: "alder" },
      "select assignment_id from reviewer_drafts",
    ),
  ).toEqual(
    expect.arrayContaining([
      { assignment_id: separatedRound.assignmentId },
      { assignment_id: sibling },
    ]),
  );
});
