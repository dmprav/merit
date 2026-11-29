import { recordAuditEvent } from "@merit/audit/server/record";
import type { Transaction } from "@merit/db";

import type { DecisionAuditAction } from "../../../domain/audit-actions";

type AuditRecord = Parameters<typeof recordAuditEvent>[1];

/** Records one of Decisions' own audit actions; the type rejects any other name. */
export const recordDecisionAuditEvent = (
  tx: Transaction,
  event: Omit<AuditRecord, "action"> & { action: DecisionAuditAction },
) => recordAuditEvent(tx, event);
