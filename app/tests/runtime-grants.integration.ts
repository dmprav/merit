import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { expect } from "vite-plus/test";

import { withDatabase } from "@merit/db";
import {
  grantRuntimePrivileges,
  grantWebPrivileges,
  grantWorkerPrivileges,
} from "@merit/db/runtime-grants";
import { databaseTest } from "@merit/test-support/database";

const quote = (role: string) => `"${role.replaceAll('"', '""')}"`;

const it = databaseTest.extend("logins", { scope: "file" }, async ({ database }, { onCleanup }) => {
  const suffix = randomUUID().replaceAll("-", "");
  const app = `app_${suffix}`;
  const web = `web_${suffix}`;
  const worker = `worker_${suffix}`;
  const password = randomUUID();
  const created: string[] = [];
  onCleanup(async () => {
    for (const role of created.toReversed()) {
      await database.client.query(`DROP OWNED BY ${quote(role)}`);
      await database.client.query(`DROP ROLE IF EXISTS ${quote(role)}`);
    }
  });

  const createRole = async (role: string, statement: string) => {
    await database.client.query(statement);
    created.push(role);
  };

  await createRole(app, `CREATE ROLE ${quote(app)} NOLOGIN NOBYPASSRLS`);
  await createRole(web, `CREATE ROLE ${quote(web)} LOGIN NOBYPASSRLS PASSWORD '${password}'`);
  await createRole(worker, `CREATE ROLE ${quote(worker)} LOGIN NOBYPASSRLS PASSWORD '${password}'`);
  await database.client.query(`GRANT ${quote(app)} TO ${quote(web)}, ${quote(worker)}`);
  await grantRuntimePrivileges(database.client, app);
  await grantWebPrivileges(database.client, web);
  await grantWorkerPrivileges(database.client, worker);

  const connect = (role: string) => {
    const url = new URL(database.connectionString);
    url.username = role;
    url.password = password;
    return url.href;
  };

  return { web: connect(web), worker: connect(worker) };
});

const thrownText = (error: unknown) => {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if ("message" in current && typeof current.message === "string") {
      parts.push(current.message);
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return parts.join("\n");
};

const scoped = async (connection: string, scope: unknown, statement: string) =>
  withDatabase(connection, (db) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('merit.scope', ${JSON.stringify(scope)}, true)`);
      return tx.execute(sql.raw(statement));
    }),
  );

it("grants cross-tenant reconciliation only to the worker login", async ({ logins }) => {
  await expect(
    withDatabase(logins.web, (db) =>
      db.execute(sql`select * from merit_pending_invitation_dispatches(1, '')`),
    ),
  ).rejects.toSatisfy((error: unknown) => /permission denied/i.test(thrownText(error)));
  const pending = await withDatabase(logins.worker, (db) =>
    db.execute(sql`select * from merit_pending_invitation_dispatches(1, '')`),
  );
  expect(pending.rows).toEqual([]);
});

const sharedFunctions = [
  "merit_assignment_summary()",
  "merit_prune_provider_admissions()",
  "merit_retry_reviewer_message(uuid)",
  "merit_reviewer_assessment_placement(uuid)",
  "merit_reviewer_submission_limited(uuid)",
  "merit_user_running_assistant_conversations()",
  "merit_version_is_recording(oid,tid)",
];
const webFunctions = [
  "merit_discard_staged_pdf(uuid)",
  "merit_stop_workspace_assistant_turns()",
  "merit_workspace_active_ai_review_runs()",
];
const workerFunctions = [
  "merit_acknowledge_invitation_dispatch(text,text)",
  "merit_ai_review_run_address(text,uuid)",
  "merit_assistant_conversations_needing_work(integer,text)",
  "merit_finish_reviewer_message(uuid,uuid,text)",
  "merit_pending_ai_review_runs(text,uuid,integer)",
  "merit_pending_invitation_dispatches(integer,text)",
  "merit_pending_reviewer_messages(integer,uuid)",
  "merit_reserve_ai_spend(text,uuid,bigint)",
  "merit_reviewer_message_actor(uuid)",
  "merit_settle_ai_provider_attempt(text,uuid,text,integer,integer,text,integer,integer,integer,integer,text,bigint)",
];

it.for(["web", "worker"] as const)(
  "grants exact function access to the %s login",
  async (login, { logins }) => {
    const functions = await withDatabase(logins[login], (db) =>
      db.execute<{ signature: string }>(sql`
      SELECT p.oid::regprocedure::text AS signature
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND (p.proacl IS NOT NULL OR p.proname = 'merit_enqueue_file_deletion')
        AND has_function_privilege(p.oid, 'EXECUTE')
    `),
    );
    expect(functions.rows.map(({ signature }) => signature).toSorted()).toEqual(
      [...sharedFunctions, ...(login === "web" ? webFunctions : workerFunctions)].toSorted(),
    );
  },
);

const readInsert = ["INSERT", "SELECT"];
const readInsertDelete = ["DELETE", ...readInsert];
const sharedTables = {
  access_request_limits: [],
  access_requests: [],
  ai_provider_attempts: [],
  ai_provider_spend: [],
  ai_review_citations: readInsert,
  ai_review_items: readInsert,
  ai_review_questions: readInsert,
  ai_review_run_leases: readInsertDelete,
  ai_review_runs: readInsert,
  ai_review_sections: readInsert,
  ai_reviews: readInsert,
  app_users: ["SELECT"],
  application_cases: readInsertDelete,
  application_creation_receipts: readInsert,
  application_pdfs: readInsert,
  assessment_version_observations: readInsert,
  assessment_versions: readInsert,
  assessments: readInsert,
  assistant_actions: readInsertDelete,
  assistant_consents: ["SELECT"],
  assistant_conversations: readInsertDelete,
  assistant_dependencies: readInsertDelete,
  assistant_message_citations: readInsert,
  assistant_messages: readInsert,
  assistant_sources: readInsert,
  audit_events: readInsert,
  committee_decision_versions: readInsert,
  contacts: readInsert,
  criteria_version_items: readInsert,
  criteria_versions: readInsert,
  decision_condition_confirmations: readInsert,
  demo_entry_limits: [],
  funding_rounds: readInsertDelete,
  grant_navigation_pins: [],
  guest_sessions: [],
  material_draft_answers: readInsertDelete,
  material_drafts: readInsertDelete,
  material_version_answers: readInsert,
  material_version_evidence: readInsert,
  material_versions: readInsert,
  memberships: ["SELECT"],
  organization_invitations: [],
  organizations: ["SELECT"],
  pending_file_deletions: [],
  provider_admissions: readInsert,
  recommendation_versions: readInsert,
  review_assignments: readInsert,
  review_requests: readInsert,
  review_states: readInsert,
  reviewer_command_receipts: readInsert,
  reviewer_draft_observations: readInsertDelete,
  reviewer_drafts: readInsert,
  reviewer_messages: readInsert,
  round_creation_receipts: readInsert,
  version_recordings: [],
};

const webTables = {
  ...sharedTables,
  access_request_limits: readInsertDelete,
  access_requests: readInsert,
  app_users: readInsert,
  assistant_consents: readInsertDelete,
  demo_entry_limits: readInsert,
  grant_navigation_pins: readInsertDelete,
  guest_sessions: readInsert,
  memberships: readInsertDelete,
  organization_invitations: ["INSERT"],
  organizations: readInsert,
};

const sharedColumnUpdates: Record<string, string[]> = {
  ai_review_run_leases: ["case_id", "user_id", "claimed_at", "admission_id"],
  ai_review_runs: ["state", "retry_at"],
  app_users: ["name"],
  application_cases: [
    "material_version",
    "search_title",
    "search_applicant",
    "intake_status",
    "withdrawn_on",
    "withdrawal_reason",
    "withdrawal_recorder_user_id",
    "withdrawal_recorder_name",
    "withdrawal_recorded_at",
    "summary",
    "summary_author_user_id",
    "summary_author_name",
    "summary_recorded_at",
    "attention",
    "contact_id",
    "revision",
  ],
  application_pdfs: ["case_id", "attached_at"],
  assistant_conversations: [
    "status",
    "state",
    "revision",
    "updated_at",
    "stopped_by_consent",
    "model_attempt_id",
    "model_attempt_until",
    "model_attempt_sent",
  ],
  contacts: ["name", "email", "affiliation", "archived", "revision"],
  funding_rounds: [
    "title",
    "purpose",
    "manager_name",
    "manager_user_id",
    "currency",
    "budget_minor_units",
    "budget_established",
    "budget_previously_established",
    "meeting_date",
    "snapshot_date",
    "decision_status",
    "criteria_version",
    "revision",
    "ended_at",
  ],
  material_drafts: [
    "base_material_version",
    "kind",
    "title",
    "applicant",
    "project_period",
    "pdfs",
    "requested",
    "reason",
    "revision",
    "updated_at",
  ],
  memberships: ["version"],
  organization_invitations: ["delivery"],
  organizations: ["name"],
  provider_admissions: ["finished_at"],
  review_assignments: [
    "status",
    "revision",
    "reviewer_user_id",
    "membership_id",
    "assessment_id",
    "conflict",
    "accepted_at",
    "expires_at",
    "access_revoked_at",
  ],
  review_requests: [
    "status",
    "closed_by_user_id",
    "closed_by_name",
    "closed_by_recorded_at",
    "closed_by_provenance_interface",
    "closed_by_provenance_client_id",
    "closed_cause",
  ],
  review_states: ["revision"],
  reviewer_drafts: [
    "position",
    "amount",
    "reasoning",
    "note",
    "revision",
    "last_command_id",
    "updated_at",
  ],
};

const webColumnUpdates: Record<string, string[]> = {
  ...sharedColumnUpdates,
  access_request_limits: ["attempts"],
  access_requests: ["reviewed_at", "reviewed_by"],
  demo_entry_limits: ["attempts"],
  grant_navigation_pins: ["position"],
  guest_sessions: ["expires_at"],
  memberships: ["role", "administration", "version"],
  organization_invitations: ["revoked_at", "accepted_at", "accepted_by", "delivery"],
  organizations: ["name", "demo_expires_at"],
};

const providerAttemptInsert = [
  "organization_id",
  "attempt_id",
  "feature",
  "conversation_id",
  "turn_number",
  "run_id",
  "requested_model",
  "provider",
];
const invitationSelect = [
  "id",
  "organization_id",
  "email",
  "purpose",
  "administration",
  "role",
  "token_hash",
  "invited_by",
  "created_at",
  "expires_at",
  "revoked_at",
  "accepted_at",
  "accepted_by",
  "delivery",
];

it.for(["web", "worker"] as const)(
  "grants exact table and column access to the %s login",
  async (login, { logins }) => {
    const grants = await withDatabase(logins[login], (db) =>
      db.execute<{ table_name: string; privileges: string[] }>(sql`
      SELECT c.relname AS table_name, ARRAY(
        SELECT DISTINCT privilege
        FROM (
          SELECT acl.privilege_type || CASE WHEN acl.is_grantable THEN '+' ELSE '' END AS privilege
          FROM aclexplode(c.relacl) acl
          WHERE acl.grantee = 0 OR pg_has_role(nullif(acl.grantee, 0), 'USAGE')
          UNION ALL
          SELECT acl.privilege_type || '(' || a.attname || ')' ||
                 CASE WHEN acl.is_grantable THEN '+' ELSE '' END
          FROM pg_attribute a
          CROSS JOIN LATERAL aclexplode(a.attacl) acl
          WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
            AND (acl.grantee = 0 OR pg_has_role(nullif(acl.grantee, 0), 'USAGE'))
        ) access
      ) AS privileges
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    `),
    );
    const tables = login === "web" ? webTables : sharedTables;
    const updates = login === "web" ? webColumnUpdates : sharedColumnUpdates;
    const expected = Object.fromEntries(
      Object.entries(tables).map(([table, privileges]) => [
        table,
        [
          ...privileges,
          ...(updates[table] ?? []).map((column) => `UPDATE(${column})`),
          ...(table === "ai_provider_attempts"
            ? providerAttemptInsert.map((column) => `INSERT(${column})`)
            : []),
          ...(table === "organization_invitations"
            ? invitationSelect.map((column) => `SELECT(${column})`)
            : []),
        ].toSorted(),
      ]),
    );
    expect(grants.rows).toHaveLength(55);
    expect(
      Object.fromEntries(
        grants.rows.map(({ table_name, privileges }) => [table_name, privileges.toSorted()]),
      ),
    ).toEqual(expected);
  },
);

it("revokes stale privileges when the shared grant file is reapplied", async ({ database }) => {
  const role = `stale_${randomUUID().replaceAll("-", "")}`;
  const quoted = quote(role);
  await database.client.query(`CREATE ROLE ${quoted} NOLOGIN`);
  try {
    await database.client.query(`
      GRANT UPDATE (id, name) ON app_users TO ${quoted};
      GRANT UPDATE (user_id, role, administration, version) ON memberships TO ${quoted};
      GRANT UPDATE ON contacts TO ${quoted};
      GRANT SELECT ON organization_invitations, guest_sessions TO ${quoted};
      GRANT EXECUTE ON FUNCTION merit_enqueue_file_deletion() TO ${quoted};
      GRANT EXECUTE ON FUNCTION merit_stop_workspace_assistant_turns() TO ${quoted};
    `);
    await grantWorkerPrivileges(database.client, role);
    await grantRuntimePrivileges(database.client, role);
    const privileges = await database.client.query(
      `SELECT
        has_column_privilege($1, 'app_users', 'id', 'UPDATE') AS user_id,
        has_column_privilege($1, 'app_users', 'name', 'UPDATE') AS user_name,
        has_column_privilege($1, 'memberships', 'user_id', 'UPDATE') AS member_user_id,
        has_column_privilege($1, 'memberships', 'version', 'UPDATE') AS member_version,
        has_column_privilege($1, 'contacts', 'organization_id', 'UPDATE') AS contact_organization,
        has_column_privilege($1, 'contacts', 'name', 'UPDATE') AS contact_name,
        has_column_privilege($1, 'organization_invitations', 'dispatch_ciphertext', 'SELECT') AS dispatch,
        has_table_privilege($1, 'guest_sessions', 'SELECT') AS sessions`,
      [role],
    );
    expect(privileges.rows).toEqual([
      {
        user_id: false,
        user_name: true,
        member_user_id: false,
        member_version: true,
        contact_organization: false,
        contact_name: true,
        dispatch: false,
        sessions: false,
      },
    ]);
    const functions = await database.client.query<{ signature: string }>(
      `SELECT p.oid::regprocedure::text AS signature
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proacl IS NOT NULL AND has_function_privilege($1, p.oid, 'EXECUTE')`,
      [role],
    );
    expect(functions.rows.map(({ signature }) => signature).toSorted()).toEqual(sharedFunctions);
  } finally {
    await database.client.query(`DROP OWNED BY ${quoted}`);
    await database.client.query(`DROP ROLE IF EXISTS ${quoted}`);
  }
});

it("lets an invitation token read an expired invitation without deleting memberships or accepting it", async ({
  database,
  logins,
}) => {
  const token = "expired-token";
  await database.client.query(
    "insert into app_users (id, name) values ('owner', 'Owner'), ('guest', 'Guest')",
  );
  await database.client.query(
    "insert into organizations (id, name, slug) values ('cedar', 'Cedar', 'cedar')",
  );
  await database.client.query(
    `insert into memberships (organization_id, user_id, role, administration)
     values ('cedar', 'owner', 'program_manager', 'owner')`,
  );
  await database.client.query(
    `insert into organization_invitations
      (id, organization_id, email, purpose, administration, role, token_hash, invited_by, created_at, expires_at)
     values
      ('expired', 'cedar', 'guest@example.test', 'team', 'none', 'reviewer', $1, 'owner',
        statement_timestamp() - interval '8 days', statement_timestamp() - interval '1 day')`,
    [token],
  );

  const visible = await scoped(
    logins.web,
    { kind: "invitation", tokenHash: token },
    "select id from organization_invitations",
  );
  expect(visible.rows).toEqual([{ id: "expired" }]);
  const removed = await scoped(
    logins.web,
    { kind: "invitation", tokenHash: token },
    "delete from memberships",
  );
  expect(removed.rowCount).toBe(0);
  const delivered = await scoped(
    logins.web,
    { kind: "invitation", tokenHash: token },
    "update organization_invitations set delivery = 'failed'",
  );
  expect(delivered.rowCount).toBe(1);
  // Delivery keeps the expired row updatable. Setting acceptance then fails the
  // new-row check instead of matching zero rows.
  await expect(
    scoped(
      logins.web,
      { kind: "invitation", tokenHash: token },
      "update organization_invitations set accepted_at = statement_timestamp()",
    ),
  ).rejects.toSatisfy((error: unknown) => /row-level security/i.test(thrownText(error)));
  const stillPending = await database.client.query<{ accepted_at: Date | null }>(
    "select accepted_at from organization_invitations where id = 'expired'",
  );
  expect(stillPending.rows).toEqual([{ accepted_at: null }]);
});

it("refuses demo creation for an inactive account", async ({ database, logins }) => {
  await database.client.query(
    "insert into app_users (id, name, active) values ('inactive', 'Inactive', false)",
  );
  await expect(
    scoped(
      logins.web,
      { kind: "demo", userId: "inactive", newId: "demo-inactive" },
      `insert into organizations (id, name, slug, kind, demo_expires_at, demo_seed_version)
       values ('demo-inactive', 'Demo', 'demo-inactive', 'demo', statement_timestamp() + interval '1 day', 1)`,
    ),
  ).rejects.toSatisfy((error: unknown) => /row-level security/i.test(thrownText(error)));
});

it("locks a user row without an identifier update grant", async ({ database, logins }) => {
  await database.client.query(`
    insert into app_users (id, name) values ('locked', 'Locked');
    insert into organizations (id, name, slug) values ('elm', 'Elm', 'elm');
    insert into memberships (organization_id, user_id, role)
      values ('elm', 'locked', 'program_manager')
  `);
  const locked = await scoped(
    logins.web,
    { kind: "workspace", userId: "locked", slug: "elm" },
    "select id from app_users where id = 'locked' for update",
  );
  expect(locked.rows).toEqual([{ id: "locked" }]);
});
