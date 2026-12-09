import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { appUsers } from "@merit/auth/schema";
import { positiveCheck, uuidPk } from "@merit/db/schema";
import type { Provenance } from "@merit/identity";

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuidPk(),
    // The baseline installs the organization FK without a reverse package dependency.
    organizationId: text("organization_id").notNull(),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => appUsers.id),
    actorName: text("actor_name"),
    provenance: jsonb().$type<Provenance>(),
    action: text().notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    targetRevision: integer("target_revision"),
    targetName: text("target_name"),
    roundId: text("round_id"),
    applicationId: text("case_id"),
    assignmentId: text("assignment_id"),
    formatVersion: integer("format_version").notNull().default(1),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    recordedAt: timestamp("recorded_at", { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("audit_events_workspace_time_idx").on(table.organizationId, table.recordedAt, table.id),
    index("audit_events_subject_idx")
      .on(table.organizationId, table.targetType, table.targetId, table.targetRevision)
      .where(sql`${table.targetRevision} IS NOT NULL`),
    index("audit_events_subject_time_idx").on(
      table.organizationId,
      table.targetType,
      table.targetId,
      table.recordedAt,
      table.id,
    ),
    index("audit_events_round_time_idx")
      .on(table.organizationId, table.roundId, table.recordedAt, table.id)
      .where(sql`${table.roundId} IS NOT NULL`),
    index("audit_events_actor_user_idx").on(table.actorUserId),
    index("audit_events_actor_time_idx").on(
      table.organizationId,
      table.actorUserId,
      table.recordedAt,
      table.id,
    ),
    index("audit_events_assignment_idx")
      .on(table.organizationId, table.assignmentId, table.recordedAt, table.id)
      .where(sql`${table.assignmentId} IS NOT NULL`),
    positiveCheck("audit_events_format_version_check", table.formatVersion),
  ],
).enableRLS();
