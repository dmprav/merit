import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  integer,
  unique,
  uniqueIndex,
  uuid,
  timestamp,
} from "drizzle-orm/pg-core";

import { administrationLevels, membershipRoles } from "@merit/access";
import { appUsers } from "@merit/auth/schema";
import {
  enumCheck,
  nonNegativeCheck,
  normalizedEmailCheck,
  sqlStringList,
  uuidPk,
} from "@merit/db/schema";

import { reservedWorkspaceSlugs } from "../../domain/workspace-slug";

export const organizations = pgTable(
  "organizations",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    slug: text().notNull().unique("organizations_slug_key"),
    kind: text({ enum: ["standard", "demo"] })
      .notNull()
      .default("standard"),
    demoExpiresAt: timestamp("demo_expires_at", { withTimezone: true }),
    demoSeedVersion: integer("demo_seed_version"),
  },
  (table) => [
    check(
      "organizations_demo_check",
      sql`(${table.kind} = 'standard' AND ${table.demoExpiresAt} IS NULL AND ${table.demoSeedVersion} IS NULL) OR (${table.kind} = 'demo' AND ${table.demoExpiresAt} IS NOT NULL AND ${table.demoSeedVersion} IS NOT NULL AND ${table.demoSeedVersion} > 0)`,
    ),
    check(
      "organizations_slug_check",
      sql`${table.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(${table.slug}) <= 80 AND ${table.slug} NOT IN (${sqlStringList(reservedWorkspaceSlugs)})`,
    ),
    // The operator directory lists standard organizations by name. Demo rows stay out of that scan.
    index("organizations_standard_name_idx")
      .on(table.name, table.id)
      .where(sql`${table.kind} = 'standard'`),
    index("organizations_demo_expiry_idx")
      .on(table.demoExpiresAt)
      .where(sql`${table.kind} = 'demo'`),
  ],
).enableRLS();

export const memberships = pgTable(
  "memberships",
  {
    id: uuid().notNull().defaultRandom(),
    email: text(),
    organizationId: text("organization_id").notNull(),
    userId: text("user_id").notNull(),
    role: text({ enum: membershipRoles }).notNull(),
    administration: text({ enum: administrationLevels }).notNull().default("none"),
    version: integer().notNull().default(0),
  },
  (table) => [
    unique("memberships_id_key").on(table.id),
    unique("memberships_email_key").on(table.organizationId, table.email),
    normalizedEmailCheck("memberships_email_check", table.email),
    uniqueIndex("memberships_owner_key")
      .on(table.organizationId)
      .where(sql`${table.administration} = 'owner'`),
    enumCheck("memberships_administration_check", table.administration, administrationLevels),
    primaryKey({ name: "memberships_pkey", columns: [table.organizationId, table.userId] }),
    foreignKey({
      name: "memberships_organization_id_fkey",
      columns: [table.organizationId],
      foreignColumns: [organizations.id],
    }),
    foreignKey({
      name: "memberships_user_id_fkey",
      columns: [table.userId],
      foreignColumns: [appUsers.id],
    }),
    index("memberships_user_id_idx").on(table.userId),
    index("memberships_organization_id_idx").on(table.organizationId, table.id),
    enumCheck("memberships_role_check", table.role, membershipRoles),
    check(
      "memberships_access_check",
      sql`${table.administration} <> 'owner' OR ${table.role} = 'program_manager'`,
    ),
    nonNegativeCheck("memberships_version_check", table.version),
  ],
).enableRLS();

/** One admitted provider call. Assistant model steps and AI reviews share the table. */
const providerCallKinds = ["assistant_step", "ai_review"] as const;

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
    // The target of a lease's tenant-scoped foreign key.
    unique("provider_admissions_owner_key").on(table.organizationId, table.id),
    index("provider_admissions_started_idx").on(table.organizationId, table.startedAt),
    index("provider_admissions_user_idx").on(table.userId),
  ],
).enableRLS();
