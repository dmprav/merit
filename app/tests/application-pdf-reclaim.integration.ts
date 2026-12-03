import { expect } from "vite-plus/test";

import { reclaimApplicationFiles } from "@merit/applications/server/maintenance";
import { requireMaintenanceDatabase } from "@merit/db";
import { databaseTest as it } from "@merit/test-support/database";

const queued = "files/11111111-1111-4111-8111-111111111111";

it("keeps a queued object when deletion fails and removes the receipt after it succeeds", async ({
  db,
  database,
}) => {
  await database.client.query("INSERT INTO pending_file_deletions (object_key) VALUES ($1)", [
    queued,
  ]);
  const quiet = { async *list() {} };
  const maintenance = await requireMaintenanceDatabase(db);
  await expect(
    reclaimApplicationFiles(maintenance, {
      ...quiet,
      delete: async () => {
        throw new Error("unavailable");
      },
    }),
  ).rejects.toThrow("unavailable");
  expect(
    (
      await database.client.query(
        "SELECT object_key FROM pending_file_deletions WHERE object_key = $1",
        [queued],
      )
    ).rows,
  ).toEqual([{ object_key: queued }]);

  await reclaimApplicationFiles(maintenance, { ...quiet, delete: async () => undefined });
  expect(
    (
      await database.client.query(
        "SELECT object_key FROM pending_file_deletions WHERE object_key = $1",
        [queued],
      )
    ).rows,
  ).toEqual([]);
});
