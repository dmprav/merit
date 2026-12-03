import { sql } from "drizzle-orm";

import { removeDemoAudit } from "@merit/audit/server/demo";
import { removeExpiredGuestBatch } from "@merit/auth/server";
import { removeDemoContacts } from "@merit/contacts/server/demo";
import type { Database } from "@merit/db";
import { removeDemoFunding } from "@merit/grantmaking/server/demo";
import { canRemoveGuest, removeExpiredDemos } from "@merit/organizations/server/demo";

import type { DemoCleanup } from "./application-pdfs/reclaim.server";

/** Operator composition that removes expired demo content, then expired guest identities. */
export const expiredDemoCleanup = (db: Database): DemoCleanup => ({
  assertMaintenance: async () => {
    const privileges = await db.execute<{ filtered: boolean }>(
      sql`select bool_or(row_security_active(oid)) as filtered from pg_class
          where relnamespace = 'public'::regnamespace and relrowsecurity`,
    );
    if (privileges.rows[0]?.filtered !== false) {
      throw new Error("Demo cleanup requires the maintenance database credential.");
    }
  },
  removeDemos: async () => {
    let removed;
    do {
      removed = await removeExpiredDemos(db, async (tx, id) => {
        await removeDemoAudit(tx, id);
        await removeDemoFunding(tx, id);
        await removeDemoContacts(tx, id);
      });
    } while (removed === 100);
  },
  removeGuests: async () => {
    let guestCursor: string | null = null;
    do {
      const batch = await removeExpiredGuestBatch(db, canRemoveGuest, guestCursor ?? undefined);
      guestCursor = batch.nextCursor;
    } while (guestCursor !== null);
  },
});
