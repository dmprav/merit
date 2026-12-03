import { sql } from "drizzle-orm";

import { forgetQueuedFileDeletion, nextQueuedFileDeletions } from "@merit/applications/server";
import type { Database } from "@merit/db";
import { orphanedFileKeys } from "@merit/storage";

type Objects = {
  delete(key: string): Promise<void>;
  list(prefix: string): AsyncIterable<{ key: string; modifiedAt: Date }>;
};

/** Deletes objects queued by attachment removal, then objects older than a day that no row references. */
export const reclaimApplicationFiles = async (db: Database, objects: Objects, now = new Date()) => {
  for (;;) {
    const pending = await nextQueuedFileDeletions(db);
    if (pending.length === 0) {
      break;
    }
    for (const row of pending) {
      await objects.delete(row.object_key);
      await forgetQueuedFileDeletion(db, row.object_key);
    }
  }

  const retainedRows = await db.execute<{ object_key: string }>(
    sql`select object_key from application_pdfs where object_key is not null`,
  );
  const retained = new Set(retainedRows.rows.map((row) => row.object_key));
  for await (const object of objects.list("files/")) {
    for (const key of orphanedFileKeys([object], retained, now)) {
      await objects.delete(key);
    }
  }
};

export type DemoCleanup = {
  assertMaintenance: () => Promise<void>;
  removeDemos: () => Promise<void>;
  removeGuests: () => Promise<void>;
};

/** Lists object storage before any demo row is deleted, then drains queued and orphaned files. */
export const removeExpiredDemoData = async (db: Database, objects: Objects, steps: DemoCleanup) => {
  await objects.list("files/")[Symbol.asyncIterator]().next();
  await steps.assertMaintenance();
  await steps.removeDemos();
  await steps.removeGuests();
  await reclaimApplicationFiles(db, objects);
};
