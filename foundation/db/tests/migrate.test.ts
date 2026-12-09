import { migrate as migrateDrizzle } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { expect, test, vi } from "vite-plus/test";

import { migrate } from "../database/migrate";

vi.mock("drizzle-orm/node-postgres/migrator", () => ({ migrate: vi.fn() }));

test("keeps the migration failure when releasing the advisory lock also fails", async () => {
  const migrationError = new Error("Migration failed");
  const unlockError = new Error("Connection terminated");
  vi.mocked(migrateDrizzle).mockRejectedValueOnce(migrationError);
  const client = new Client();
  const query = vi
    .spyOn(client, "query")
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(unlockError);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

  try {
    await expect(migrate(client)).rejects.toBe(migrationError);
    expect(query.mock.calls).toEqual([
      ["SET lock_timeout = '10s'"],
      ["SELECT pg_advisory_lock(48219371)"],
      ["SELECT pg_advisory_unlock(48219371)"],
    ]);
    expect(warn).toHaveBeenCalledWith(expect.any(String), unlockError);
  } finally {
    warn.mockRestore();
  }
});
