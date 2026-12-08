import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { expect } from "vite-plus/test";

import { withDatabase } from "@merit/db";
import { grantRuntimePrivileges, grantWorkerPrivileges } from "@merit/db/runtime-grants";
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

  const privileges = async (connection: string) =>
    (
      await withDatabase(connection, (db) =>
        db.execute<{
          pending: boolean;
          finish: boolean;
          running: boolean;
          messages: boolean;
          message_actor: boolean;
          acknowledge: boolean;
          retry: boolean;
          stop_turns: boolean;
        }>(sql`
          select
            has_function_privilege(current_user, 'merit_pending_invitation_dispatches(integer, text)', 'EXECUTE') as pending,
            has_function_privilege(current_user, 'merit_finish_reviewer_message(uuid, uuid, text)', 'EXECUTE') as finish,
            has_function_privilege(current_user, 'merit_assistant_conversations_needing_work(integer, text)', 'EXECUTE') as running,
            has_function_privilege(current_user, 'merit_pending_reviewer_messages(integer, uuid)', 'EXECUTE') as messages,
            has_function_privilege(current_user, 'merit_reviewer_message_actor(uuid)', 'EXECUTE') as message_actor,
            has_function_privilege(current_user, 'merit_acknowledge_invitation_dispatch(text, text)', 'EXECUTE') as acknowledge,
            has_function_privilege(current_user, 'merit_retry_reviewer_message(uuid)', 'EXECUTE') as retry,
            has_function_privilege(current_user, 'merit_stop_workspace_assistant_turns()', 'EXECUTE') as stop_turns
        `),
      )
    ).rows[0];

  expect(await privileges(logins.web)).toEqual({
    pending: false,
    finish: false,
    running: false,
    messages: false,
    message_actor: false,
    acknowledge: false,
    retry: true,
    stop_turns: true,
  });
  expect(await privileges(logins.worker)).toEqual({
    pending: true,
    finish: true,
    running: true,
    messages: true,
    message_actor: true,
    acknowledge: true,
    retry: true,
    stop_turns: true,
  });
});

it("revokes identifier updates and worker functions when the grant file is reapplied", async ({
  database,
}) => {
  const role = `stale_${randomUUID().replaceAll("-", "")}`;
  const quoted = quote(role);
  await database.client.query(`CREATE ROLE ${quoted} NOLOGIN`);
  try {
    await database.client.query(`GRANT UPDATE (id, name) ON app_users TO ${quoted}`);
    await database.client.query(
      `GRANT UPDATE (user_id, role, administration, version) ON memberships TO ${quoted}`,
    );
    await database.client.query(
      `GRANT EXECUTE ON FUNCTION
        merit_finish_reviewer_message(uuid, uuid, text),
        merit_assistant_conversations_needing_work(integer, text),
        merit_pending_reviewer_messages(integer, uuid),
        merit_pending_invitation_dispatches(integer, text),
        merit_acknowledge_invitation_dispatch(text, text)
      TO ${quoted}`,
    );
    await grantRuntimePrivileges(database.client, role);
    const privileges = await database.client.query<{
      user_id: boolean;
      name: boolean;
      membership_user: boolean;
      version: boolean;
      pending: boolean;
      finish: boolean;
      running: boolean;
      messages: boolean;
      acknowledge: boolean;
    }>(
      `select
        has_column_privilege($1, 'app_users', 'id', 'UPDATE') as user_id,
        has_column_privilege($1, 'app_users', 'name', 'UPDATE') as name,
        has_column_privilege($1, 'memberships', 'user_id', 'UPDATE') as membership_user,
        has_column_privilege($1, 'memberships', 'version', 'UPDATE') as version,
        has_function_privilege($1, 'merit_pending_invitation_dispatches(integer, text)', 'EXECUTE') as pending,
        has_function_privilege($1, 'merit_finish_reviewer_message(uuid, uuid, text)', 'EXECUTE') as finish,
        has_function_privilege($1, 'merit_assistant_conversations_needing_work(integer, text)', 'EXECUTE') as running,
        has_function_privilege($1, 'merit_pending_reviewer_messages(integer, uuid)', 'EXECUTE') as messages,
        has_function_privilege($1, 'merit_acknowledge_invitation_dispatch(text, text)', 'EXECUTE') as acknowledge`,
      [role],
    );
    expect(privileges.rows).toEqual([
      {
        user_id: false,
        name: true,
        membership_user: false,
        version: true,
        pending: false,
        finish: false,
        running: false,
        messages: false,
        acknowledge: false,
      },
    ]);
  } finally {
    await database.client.query(`DROP OWNED BY ${quoted}`);
    await database.client.query(`DROP ROLE IF EXISTS ${quoted}`);
  }
});

it("does not grant updates of user or membership identifiers", async ({ logins }) => {
  const privileges = await withDatabase(logins.web, (db) =>
    db.execute<{
      user_id: boolean;
      name: boolean;
      membership_user: boolean;
      version: boolean;
      expires_at: boolean;
      delivery: boolean;
    }>(sql`
      select
        has_column_privilege(current_user, 'app_users', 'id', 'UPDATE') as user_id,
        has_column_privilege(current_user, 'app_users', 'name', 'UPDATE') as name,
        has_column_privilege(current_user, 'memberships', 'user_id', 'UPDATE') as membership_user,
        has_column_privilege(current_user, 'memberships', 'version', 'UPDATE') as version,
        has_column_privilege(current_user, 'organization_invitations', 'expires_at', 'UPDATE') as expires_at,
        has_column_privilege(current_user, 'organization_invitations', 'delivery', 'UPDATE') as delivery
    `),
  );
  expect(privileges.rows).toEqual([
    {
      user_id: false,
      name: true,
      membership_user: false,
      version: true,
      expires_at: false,
      delivery: true,
    },
  ]);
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
