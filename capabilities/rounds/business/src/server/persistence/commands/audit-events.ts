import { recordAuditEvent } from "@merit/audit/server/record";
import type { Transaction } from "@merit/db";

import type { RoundAuditAction } from "../../../domain/preparation";

type AuditRecord = Parameters<typeof recordAuditEvent>[1];

export const recordRoundAuditEvent = (
  tx: Transaction,
  event: Omit<AuditRecord, "action"> & { action: RoundAuditAction },
) => recordAuditEvent(tx, event);
