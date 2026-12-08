import { eq } from "drizzle-orm";

import { appUsers } from "@merit/auth/schema";
import type { Transaction } from "@merit/db";

import { auditRecordSchema, type AuditRecord } from "../../../domain/event";
import { auditEvents } from "../schema";

const eventRow = (event: AuditRecord, name: string | null) => ({
  organizationId: event.organizationId,
  actorUserId: event.actor.userId,
  actorName: name,
  provenance: event.actor.provenance,
  action: event.action,
  targetType: event.target.type,
  targetId: event.target.id,
  targetRevision: event.target.revision,
  targetName: event.target.name,
  roundId: event.context?.roundId,
  applicationId: event.context?.applicationId,
  assignmentId: event.context?.assignmentId,
  formatVersion: event.formatVersion ?? 1,
  details: event.details ?? {},
  recordedAt: event.recordedAt,
});

type NamedActorRecord = AuditRecord & { actor: { name: string | null } };

/** Bulk writers already hold the actor's current name and the affected resource locks. */
export const recordAuditEvents = async (tx: Transaction, events: NamedActorRecord[]) => {
  const rows = events.map((event) => {
    const parsed = auditRecordSchema.parse(event);
    return eventRow(parsed, event.actor.name);
  });
  // Keep the number of bind parameters below PostgreSQL's statement limit.
  const batchSize = 1000;
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    await tx.insert(auditEvents).values(rows.slice(offset, offset + batchSize));
  }
};

/** Trusted capability integration. The caller authorizes the action, supplies
 * current identity facts, and holds its locks until this transaction commits. */
export const recordAuditEvent = async (tx: Transaction, input: AuditRecord) => {
  const event = auditRecordSchema.parse(input);
  const name =
    event.actor.name === undefined
      ? ((
          await tx
            .select({ name: appUsers.name })
            .from(appUsers)
            .where(eq(appUsers.id, event.actor.userId))
        )[0]?.name ?? null)
      : event.actor.name;
  await tx.insert(auditEvents).values(eventRow(event, name));
};
