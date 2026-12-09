import { sql } from "drizzle-orm";
import { boolean, check, pgTable, text, unique } from "drizzle-orm/pg-core";

import {
  nonNegativeCheck,
  normalizedEmailCheck,
  optimisticRevision,
  publicIdColumn,
  uuidPk,
} from "@merit/db/schema";
import { organizations } from "@merit/organizations/schema";

export const contacts = pgTable(
  "contacts",
  {
    // The UUID stays the key: clients supply it to make creation idempotent, and grant work refers to it.
    id: uuidPk(),
    publicId: publicIdColumn(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text().notNull(),
    email: text().notNull().default(""),
    affiliation: text().notNull().default(""),
    archived: boolean().notNull().default(false),
    revision: optimisticRevision(),
  },
  (table) => [
    unique("contacts_owner_key").on(table.organizationId, table.id),
    unique("contacts_public_id_key").on(table.publicId),
    check(
      "contacts_identity_check",
      sql`length(btrim(${table.name})) > 0 OR length(btrim(${table.email})) > 0`,
    ),
    normalizedEmailCheck("contacts_email_check", table.email),
    nonNegativeCheck("contacts_revision_check", table.revision),
  ],
).enableRLS();
