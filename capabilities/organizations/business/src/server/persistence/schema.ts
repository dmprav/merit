import { getTableColumns, sql } from "drizzle-orm";
import { pgTable, text, timestamp, index, uniqueIndex, check } from "drizzle-orm/pg-core";

import { administrationLevels, teamAdministrationLevels, teamRoles } from "@merit/access";
import { appUsers } from "@merit/auth/schema";
import { enumCheck, normalizedEmailCheck, sqlStringList } from "@merit/db/schema";

import { organizations } from "./membership-schema";

const invitationDeliveries = ["pending", "sent", "failed"] as const;

export const invitations = pgTable(
  "organization_invitations",
  {
    id: text().primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    email: text().notNull(),
    purpose: text({ enum: ["provisioning", "team"] })
      .notNull()
      .default("provisioning"),
    administration: text({ enum: administrationLevels }).notNull().default("owner"),
    role: text({ enum: teamRoles }).notNull().default("program_manager"),
    dispatchCiphertext: text("dispatch_ciphertext"),
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: text("invited_by")
      .notNull()
      .references(() => appUsers.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: text("accepted_by").references(() => appUsers.id),
    delivery: text({ enum: invitationDeliveries }).notNull().default("pending"),
  },
  (table) => [
    index("organization_invitations_dispatch_idx")
      .on(table.id)
      .where(sql`${table.dispatchCiphertext} IS NOT NULL`),
    index("organization_invitations_organization_idx").on(table.organizationId, table.createdAt),
    index("organization_invitations_invited_by_idx").on(table.invitedBy),
    index("organization_invitations_accepted_by_idx").on(table.acceptedBy),
    // Expired unclosed invitations keep their slot until Resend or Replace revokes them.
    uniqueIndex("organization_invitations_pending_key")
      .on(table.organizationId, table.email)
      .where(sql`${table.revokedAt} IS NULL AND ${table.acceptedAt} IS NULL`),
    uniqueIndex("organization_invitations_provisioning_key")
      .on(table.organizationId)
      .where(
        sql`${table.purpose} = 'provisioning' AND ${table.revokedAt} IS NULL AND ${table.acceptedAt} IS NULL`,
      ),
    normalizedEmailCheck("organization_invitations_email_check", table.email),
    check(
      "organization_invitations_lifecycle_check",
      sql`(${table.revokedAt} IS NULL OR ${table.acceptedAt} IS NULL)
        AND (${table.acceptedAt} IS NULL) = (${table.acceptedBy} IS NULL)`,
    ),
    check("organization_invitations_expiry_check", sql`${table.expiresAt} > ${table.createdAt}`),
    check(
      "organization_invitations_access_check",
      sql`(${table.purpose} = 'provisioning' AND ${table.administration} = 'owner' AND ${table.role} = 'program_manager') OR (${table.purpose} = 'team' AND ${table.administration} IN (${sqlStringList(teamAdministrationLevels)}) AND ${table.role} IN (${sqlStringList(teamRoles)}))`,
    ),
    enumCheck("organization_invitations_delivery_check", table.delivery, invitationDeliveries),
  ],
).enableRLS();

const { dispatchCiphertext: _dispatchCiphertext, ...readableInvitation } =
  getTableColumns(invitations);
export { readableInvitation };
