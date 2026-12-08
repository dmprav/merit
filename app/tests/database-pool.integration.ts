import { sql } from "drizzle-orm";
import { expect, vi } from "vite-plus/test";

import { withDatabase, type Database } from "@merit/db";
import { databaseTest } from "@merit/test-support/database";

import { createRuntimeDatabasePool } from "../src/server/database-pool.server";

const it = databaseTest.extend("logins", { scope: "file" }, async ({ database }) => ({
  web: await database.createRuntimeConnection("web"),
  worker: await database.createRuntimeConnection("worker"),
}));

const rowSecurityError = "The application database role must enforce workspace row security.";

it("applies session timeouts on pooled and standalone connections", async ({ logins }) => {
  const pool = createRuntimeDatabasePool(logins.worker);

  const timeouts = (db: Database) =>
    db.execute(sql`
      SELECT current_setting('statement_timeout') AS statement_timeout,
             current_setting('lock_timeout') AS lock_timeout,
             current_setting('idle_in_transaction_session_timeout') AS idle_in_transaction_session_timeout
    `);

  const expected = [
    {
      statement_timeout: "10s",
      lock_timeout: "5s",
      idle_in_transaction_session_timeout: "15s",
    },
  ];
  try {
    expect((await withDatabase(logins.worker, timeouts)).rows).toEqual(expected);
    expect((await pool.run(timeouts)).rows).toEqual(expected);
  } finally {
    await pool.close();
  }
});

it("reuses a verified web connection after a rolled-back operation", async ({ logins }) => {
  const pool = createRuntimeDatabasePool(logins.web);

  const backend = () =>
    pool.run(
      async (db) =>
        (await db.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows[0]?.pid,
    );

  try {
    const pid = await backend();
    expect(pid).toEqual(expect.any(Number));
    await expect(
      pool.run((db) =>
        db.transaction(async (tx) => {
          await tx.execute(sql`select 1`);
          throw new Error("cancelled edit");
        }),
      ),
    ).rejects.toThrow("cancelled edit");
    expect(await backend()).toBe(pid);
    await expect(
      pool.run((db) =>
        db.transaction(async (tx) => {
          await tx.execute(
            sql`create temporary table draft_check (revision integer check (revision > 0))`,
          );
          await tx.execute(sql`insert into draft_check values (0)`);
        }),
      ),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
    expect(await backend()).toBe(pid);
  } finally {
    await pool.close();
  }
});

it("rejects the migration credential before running a pooled operation", async ({ database }) => {
  const pool = createRuntimeDatabasePool(database.connectionString);
  const operation = vi.fn(async () => "unreachable");

  try {
    await expect(pool.run(operation)).rejects.toThrow(new Error(rowSecurityError));
    expect(operation).not.toHaveBeenCalled();
  } finally {
    await pool.close();
  }
});

it.for([
  {
    change: "an existing workspace table loses row security",
    unprotect: "ALTER TABLE public.contacts DISABLE ROW LEVEL SECURITY",
    restore: "ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY",
  },
  {
    change: "a new public table has no row security",
    unprotect: "CREATE TABLE public.pool_test_unprotected (id integer primary key)",
    restore: "DROP TABLE IF EXISTS public.pool_test_unprotected",
  },
])(
  "refuses a second worker connection when $change",
  async ({ unprotect, restore }, { database, logins }) => {
    const pool = createRuntimeDatabasePool(logins.worker);
    const operation = vi.fn(async () => "unreachable");

    try {
      // Holding the already verified checkout forces another physical connection.
      await pool.run(async () => {
        await database.client.query(unprotect);
        try {
          await expect(pool.run(operation)).rejects.toThrow(new Error(rowSecurityError));
          expect(operation).not.toHaveBeenCalled();
        } finally {
          await database.client.query(restore);
        }
      });
    } finally {
      await pool.close();
    }
  },
);

it("enables row security on every workspace table for the runtime role", async ({ logins }) => {
  const unprotected = await withDatabase(logins.worker, (runtime) =>
    runtime.execute(sql`
      select relname from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')
      and relname not in ('access_requests','access_request_limits','demo_entry_limits','app_users','guest_sessions','pending_file_deletions')
      and not row_security_active(oid)`),
  );

  expect(unprotected.rows).toEqual([]);
});
