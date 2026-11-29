import { recordAuditEvent } from "@merit/audit/server/record";
import type { Transaction } from "@merit/db";

import type { ReviewAuditAction } from "../../../domain/audit-actions";

type AuditRecord = Parameters<typeof recordAuditEvent>[1];

/** Records one of Reviews' own audit actions; the type rejects any other name. */
export const recordReviewAuditEvent = (
  tx: Transaction,
  event: Omit<AuditRecord, "action"> & { action: ReviewAuditAction },
) => recordAuditEvent(tx, event);
