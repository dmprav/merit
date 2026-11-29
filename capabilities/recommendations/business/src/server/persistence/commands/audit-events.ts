import { recordAuditEvent } from "@merit/audit/server/record";
import type { Transaction } from "@merit/db";

import type { RecommendationAuditAction } from "../../../domain/audit-actions";

type AuditRecord = Parameters<typeof recordAuditEvent>[1];

/** Records one of Recommendations' own audit actions; the type rejects any other name. */
export const recordRecommendationAuditEvent = (
  tx: Transaction,
  event: Omit<AuditRecord, "action"> & { action: RecommendationAuditAction },
) => recordAuditEvent(tx, event);
