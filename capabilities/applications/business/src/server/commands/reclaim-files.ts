import type { MaintenanceDatabase } from "@merit/db";
import { orphanedFileKeys, type FileObjectMaintenance } from "@merit/storage";

import {
  forgetQueuedFileDeletion,
  nextQueuedFileDeletions,
  retainedApplicationFileKeys,
} from "../persistence/commands/pdfs";

/** Reclaim queued deletions, then day-old objects with no attachment reference. */
export const reclaimApplicationFiles = async (
  { connection }: MaintenanceDatabase,
  objects: FileObjectMaintenance,
  now = new Date(),
) => {
  for (;;) {
    const pending = await nextQueuedFileDeletions(connection);
    if (pending.length === 0) {
      break;
    }
    for (const key of pending) {
      await objects.delete(key);
      await forgetQueuedFileDeletion(connection, key);
    }
  }

  const retained = await retainedApplicationFileKeys(connection);
  for await (const object of objects.list()) {
    for (const key of orphanedFileKeys([object], retained, now)) {
      await objects.delete(key);
    }
  }
};
