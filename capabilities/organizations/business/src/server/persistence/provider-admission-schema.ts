import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { appUsers } from "@merit/auth/schema";
import { enumCheck, uuidPk } from "@merit/db/schema";

import { organizations } from "./membership-schema";

/** One admitted provider call. Assistant model steps and AI reviews share the table. */
export const providerCallKinds = ["assistant_step", "ai_review"] as const;

export type ProviderCallKind = (typeof providerCallKinds)[number];

export const providerAdmissions = pgTable(
  "provider_admissions",
  {
    id: uuidPk(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => appUsers.id),
    kind: text({ enum: providerCallKinds }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    enumCheck("provider_admissions_kind_check", table.kind, providerCallKinds),
    check(
      "provider_admissions_finished_check",
      sql`${table.finishedAt} IS NULL OR ${table.finishedAt} >= ${table.startedAt}`,
    ),
    index("provider_admissions_started_idx").on(table.organizationId, table.startedAt),
    index("provider_admissions_open_idx")
      .on(table.organizationId)
      .where(sql`${table.finishedAt} IS NULL`),
    index("provider_admissions_user_idx").on(table.userId),
  ],
);
