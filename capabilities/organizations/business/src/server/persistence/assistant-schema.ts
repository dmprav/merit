import { index, pgTable, text } from "drizzle-orm/pg-core";

import { appUsers } from "@merit/auth/schema";
import { enumCheck, recordedAt } from "@merit/db/schema";

import { organizations } from "./membership-schema";

// Presence records an active opt-in. The workspace is the unit of consent.
export const assistantConsents = pgTable(
  "assistant_consents",
  {
    organizationId: text("organization_id")
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    grantedBy: text("granted_by")
      .notNull()
      .references(() => appUsers.id),
    grantedAt: recordedAt("granted_at"),
    scope: text({ enum: ["merit_ai"] })
      .notNull()
      .default("merit_ai"),
  },
  (table) => [
    enumCheck("assistant_consents_scope_check", table.scope, ["merit_ai"]),
    index("assistant_consents_granted_by_idx").on(table.grantedBy),
  ],
).enableRLS();
