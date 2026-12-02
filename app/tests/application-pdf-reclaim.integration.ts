import { expect } from "vite-plus/test";

import { databaseTest as it } from "@merit/test-support/database";

import { reclaimApplicationFiles } from "../src/server/application-pdfs/reclaim.server";

const queued = "files/11111111-1111-4111-8111-111111111111";

it("keeps a queued object when deletion fails and removes the receipt after it succeeds", async ({
  db,
  database,
}) => {
  await database.client.query("INSERT INTO pending_file_deletions (object_key) VALUES ($1)", [
    queued,
  ]);
  const quiet = { async *list() {} };
  await expect(
    reclaimApplicationFiles(db, {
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

  await reclaimApplicationFiles(db, { ...quiet, delete: async () => undefined });
  expect(
    (
      await database.client.query(
        "SELECT object_key FROM pending_file_deletions WHERE object_key = $1",
        [queued],
      )
    ).rows,
  ).toEqual([]);
});
