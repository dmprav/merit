import { reclaimApplicationFiles } from "@merit/applications/server/maintenance";
import { removeDemoAudit } from "@merit/audit/server/demo";
import { removeExpiredGuestBatch } from "@merit/auth/server";
import { removeDemoContacts } from "@merit/contacts/server/demo";
import { requireMaintenanceDatabase, type Database } from "@merit/db";
import { removeDemoFunding } from "@merit/grantmaking/server/demo";
import { canRemoveGuest, removeExpiredDemos } from "@merit/organizations/server/demo";
import type { FileObjectMaintenance } from "@merit/storage";

/** Verify access to storage before deleting any rows and reclaim files after their owners. */
export const removeExpiredDemoData = async (db: Database, objects: FileObjectMaintenance) => {
  const listing = objects.list()[Symbol.asyncIterator]();
  await listing.next();
  await listing.return?.();

  const maintenance = await requireMaintenanceDatabase(db);
  await removeExpiredDemos(maintenance.connection, async (tx, id) => {
    await removeDemoAudit(tx, id);
    await removeDemoFunding(tx, id);
    await removeDemoContacts(tx, id);
  });

  let guestCursor: string | null = null;
  do {
    const batch = await removeExpiredGuestBatch(
      maintenance.connection,
      canRemoveGuest,
      guestCursor ?? undefined,
    );
    guestCursor = batch.nextCursor;
  } while (guestCursor !== null);

  await reclaimApplicationFiles(maintenance, objects);
};
