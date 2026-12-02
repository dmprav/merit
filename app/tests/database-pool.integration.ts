import { sql } from "drizzle-orm";
import { expect } from "vite-plus/test";

import { createDatabasePool } from "@merit/db";
import { databaseTest } from "@merit/test-support/database";

databaseTest("reuses a verified connection after a rolled-back operation", async ({ database }) => {
  const pool = createDatabasePool(await database.createRuntimeConnection());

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
