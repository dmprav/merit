import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { expect } from "vite-plus/test";

import { withDatabase } from "@merit/db";
import { actor } from "@merit/organizations/testing/workspace";

import { readReviewerAssignment } from "../src/server/queries/reviewer";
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
  reviewerScenario,
}) => {
  const scope = reviewerScope(separatedRound.assignmentId);
  expect(await rows(runtimeUrl, scope, "select assignment_id from reviewer_drafts")).toEqual([]);
  await reviewerScenario.respond("accept");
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

it("hides an accepted reviewer's draft from the manager and the workspace", async ({
  database,
  runtimeUrl,
  separatedRound,
  reviewerScenario,
}) => {
  expect(await reviewerScenario.respond("accept")).toMatchObject({ status: "ok" });
  await database.client.query(
    `INSERT INTO reviewer_draft_observations (assignment_id, position, criterion, text)
     VALUES ($1, 0, 'Need', 'Private note')
     ON CONFLICT ON CONSTRAINT reviewer_draft_observations_assignment_id_position_pk DO NOTHING`,
    [separatedRound.assignmentId],
  );
  const reviewer = reviewerScope(separatedRound.assignmentId);
  const manager = {
    kind: "assignment" as const,
    userId: actor.userId,
    assignmentId: separatedRound.assignmentId,
  };
  const workspace = { kind: "workspace" as const, userId: actor.userId, slug: "alder" };

  expect(await rows(runtimeUrl, reviewer, "select assignment_id from reviewer_drafts")).toEqual([
    { assignment_id: separatedRound.assignmentId },
  ]);
  expect(
    await rows(runtimeUrl, reviewer, "select assignment_id from reviewer_draft_observations"),
  ).toEqual([{ assignment_id: separatedRound.assignmentId }]);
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

it("locks assignment parents without granting writes to them", async ({
  runtimeUrl,
  separatedRound,
}) => {
  const scope = reviewerScope(separatedRound.assignmentId);
  for (const [table, column] of [
    ["funding_rounds", "title"],
    ["application_cases", "material_version"],
    ["organizations", "name"],
  ]) {
    expect(await rows(runtimeUrl, scope, `select id from ${table} for share`)).toHaveLength(1);
    await expect(
      scoped(runtimeUrl, scope, `update ${table} set ${column} = ${column}`),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  }
});

it.for(["reviewer", "committee_reader"])(
  "keeps workspace grant and team mutations outside the %s role",
  async (role, { database, runtimeUrl, reviewerScenario: { assignmentId } }) => {
    await database.client.query("UPDATE memberships SET role = $1 WHERE user_id = 'sam'", [role]);
    const scope = { kind: "workspace", userId: sam.userId, slug: "alder" };
    for (const [table, column] of [
      ["funding_rounds", "title"],
      ["application_cases", "material_version"],
      ["contacts", "name"],
      ["organizations", "name"],
      ["memberships", "role"],
    ]) {
      const updated = await scoped(
        runtimeUrl,
        scope,
        `update ${table} set ${column} = ${column}`,
      ).then(
        (result) => result.rowCount,
        (error: unknown) => {
          expect(error).toMatchObject({ cause: { code: "42501" } });
          return 0;
        },
      );
      expect(updated).toBe(0);
    }
    expect((await scoped(runtimeUrl, scope, "delete from memberships")).rowCount).toBe(0);
    expect(
      await rows(
        runtimeUrl,
        scope,
        `select id from review_assignments where id = '${assignmentId}'`,
      ),
    ).toEqual([{ id: assignmentId }]);
  },
);

it.for(["cancelled", "declined", "conflict"])(
  "denies reviewer writes on a %s assignment in both supported scopes",
  async (status, { database, runtimeUrl, reviewerScenario: { assignmentId } }) => {
    await database.client.query("UPDATE review_assignments SET status = $1 WHERE id = $2", [
      status,
      assignmentId,
    ]);

    for (const scope of [
      reviewerScope(assignmentId),
      { kind: "workspace", userId: sam.userId, slug: "alder" },
    ]) {
      await expect(
        scoped(
          runtimeUrl,
          scope,
          `update review_assignments set revision = revision + 1
          where id = '${assignmentId}'`,
        ),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
      await expect(
        scoped(
          runtimeUrl,
          scope,
          `insert into reviewer_messages (id, assignment_id, kind, recipient)
          values (gen_random_uuid(), '${assignmentId}', 'submission', 'dana@example.test')`,
        ),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
      await expect(
        scoped(
          runtimeUrl,
          scope,
          `insert into assessments
          (organization_id, case_id, id, contact_id, reviewer, request_id, author_user_id, position)
          select a.organization_id, a.case_id, a.id, r.contact_id, 'Sam Morgan', r.id, 'sam', 0
          from review_assignments a join review_requests r on (r.case_id, r.id) = (a.case_id, a.request_id)
          where a.id = '${assignmentId}'`,
        ),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
      expect(
        (await scoped(runtimeUrl, scope, "update review_requests set status = 'cancelled'"))
          .rowCount,
      ).toBe(0);
      await expect(
        scoped(
          runtimeUrl,
          scope,
          `insert into reviewer_command_receipts
          (assignment_id, command_id, action, result_revision)
          values ('${assignmentId}', gen_random_uuid(), 'decline', 1)`,
        ),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    }
  },
);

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
  ).toEqual([]);
  expect((await reviewerScenario.read()).material).toBeNull();
});

it("shows only the pinned material and criteria and compares newer criteria privately", async ({
  database,
  runtimeUrl,
  separatedRound: { roundId, caseId, assignmentId },
  reviewerScenario,
}) => {
  await reviewerScenario.respond("accept");
  await database.client.query(
    "INSERT INTO material_versions (case_id, version, title, change_kind) VALUES ($1, 2, 'Revised', 'revision')",
    [caseId],
  );
  await database.client.query(
    `WITH added AS (
       INSERT INTO criteria_versions (round_id, version) VALUES ($1, 2) RETURNING round_id, version
     )
     INSERT INTO criteria_version_items (round_id, version, position, criterion_id, title)
       SELECT round_id, version, 0, $2, 'New criterion' FROM added`,
    [roundId, randomUUID()],
  );
  await database.client.query("UPDATE funding_rounds SET criteria_version = 2 WHERE id = $1", [
    roundId,
  ]);

  const scope = reviewerScope(assignmentId);
  expect(await rows(runtimeUrl, scope, "select version from material_versions")).toEqual([
    { version: 1 },
  ]);
  expect(await rows(runtimeUrl, scope, "select version from criteria_versions")).toEqual([
    { version: 1 },
  ]);
  expect(
    await withDatabase(runtimeUrl, (db) => readReviewerAssignment(db, sam, assignmentId)),
  ).toMatchObject({ status: "ok", value: { assignment: { criteriaChanged: true } } });
});

it("ends evidence and draft access when a submitted assignment is revoked", async ({
  database,
  runtimeUrl,
  separatedRound: { assignmentId },
  reviewerScenario,
}) => {
  expect(await reviewerScenario.respond("accept")).toMatchObject({ status: "ok" });
  expect(await reviewerScenario.save()).toMatchObject({ status: "ok" });
  expect(await reviewerScenario.submit()).toMatchObject({ status: "ok" });
  expect(
    (
      await database.client.query("SELECT status FROM review_assignments WHERE id = $1", [
        assignmentId,
      ])
    ).rows,
  ).toEqual([{ status: "submitted" }]);
  const scope = reviewerScope(assignmentId);
  expect(await rows(runtimeUrl, scope, "select version from material_versions")).toEqual([
    { version: 1 },
  ]);
  await database.client.query(
    "UPDATE review_assignments SET access_revoked_at = now() WHERE id = $1",
    [assignmentId],
  );
  expect(await rows(runtimeUrl, scope, "select version from material_versions")).toEqual([]);
  expect(await rows(runtimeUrl, scope, "select assignment_id from reviewer_drafts")).toEqual([]);
});

it("does not read another case that reuses this request or assessment id", async ({
  database,
  runtimeUrl,
  separatedRound: { assignmentId, caseId },
  reviewerScenario,
}) => {
  expect(await reviewerScenario.respond("accept")).toMatchObject({ status: "ok" });
  await database.client.query("BEGIN");
  try {
    await database.client.query(
      `INSERT INTO application_cases (id, organization_id, round_id, position, material_version, intake_status)
       VALUES ('other-case', 'alder', 'other-round', 0, 1, 'ready')`,
    );
    await database.client.query(
      `INSERT INTO material_versions (case_id, version, title, change_kind)
       VALUES ('other-case', 1, 'Other application', 'initial')`,
    );
    await database.client.query("COMMIT");
  } catch (error) {
    await database.client.query("ROLLBACK");
    throw error;
  }
  await database.client.query(
    `INSERT INTO review_requests (
       organization_id, case_id, id, contact_id, reviewer, material_version,
       criteria_round_id, criteria_version, status, position, closed_by_user_id, closed_by_name, closed_by_recorded_at
     )
     SELECT organization_id, 'other-case', id, contact_id, reviewer, 1,
       'other-round', 1, 'cancelled', position, 'dana', 'Dana', now()
     FROM review_requests WHERE case_id = $1`,
    [caseId],
  );
  await database.client.query(
    `INSERT INTO assessments (organization_id, case_id, id, contact_id, reviewer, position)
     SELECT organization_id, 'other-case', $2, contact_id, reviewer, 0
     FROM review_requests WHERE case_id = $1`,
    [caseId, assignmentId],
  );
  await database.client.query("BEGIN");
  try {
    await database.client.query(
      `INSERT INTO assessment_versions (
         organization_id, case_id, assessment_id, version, reasoning, note
       ) VALUES ('alder', 'other-case', $1, 1, 'Private judgment', '')`,
      [assignmentId],
    );
    await database.client.query(
      `INSERT INTO assessment_version_observations (
         case_id, assessment_id, version, position, criterion, text
       ) VALUES ('other-case', $1, 1, 0, 'Need', 'Private observation')`,
      [assignmentId],
    );
    await database.client.query("COMMIT");
  } catch (error) {
    await database.client.query("ROLLBACK");
    throw error;
  }

  const scope = reviewerScope(assignmentId);
  expect(await rows(runtimeUrl, scope, "select case_id from review_requests")).toEqual([
    { case_id: caseId },
  ]);
  expect(await rows(runtimeUrl, scope, "select case_id from assessments")).toEqual([]);
  expect(await rows(runtimeUrl, scope, "select case_id from assessment_versions")).toEqual([]);
  expect(
    await rows(runtimeUrl, scope, "select case_id from assessment_version_observations"),
  ).toEqual([]);
});

it("hides another assignment's draft from this assignment scope", async ({
  database,
  runtimeUrl,
  separatedRound,
  reviewerScenario,
}) => {
  await reviewerScenario.respond("accept");
  const sibling = randomUUID();
  const requestId = randomUUID();
  await database.client.query(
    `INSERT INTO review_requests (
       organization_id, case_id, id, contact_id, reviewer, material_version, criteria_round_id,
       criteria_version, status, position, closed_by_user_id, closed_by_name, closed_by_recorded_at
     )
     SELECT organization_id, case_id, $2, contact_id, reviewer, material_version, criteria_round_id,
       criteria_version, 'cancelled', position + 1, 'dana', 'Dana', now()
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
