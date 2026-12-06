import { recordAuditEvent } from "@merit/audit/server/record";
import type { Transaction } from "@merit/db";

import {
  recommendationAuditActions,
  type RecommendationAuditAction,
} from "../../../domain/audit-actions";

type AuditRecord = Parameters<typeof recordAuditEvent>[1];

/** Records one of Recommendations' own audit actions; the type rejects any other name. */
const recordRecommendationAuditEvent = (
  tx: Transaction,
  event: Omit<AuditRecord, "action"> & { action: RecommendationAuditAction },
) => recordAuditEvent(tx, event);

/**
 * Records the event for a saved recommendation version: its target, case context and details, in
 * one place for a person's save and a prepared recommendation. A prepared one passes `recordedAt`
 * to date the event when it was recorded.
 */
export const recordRecommendationVersionEvent = (
  tx: Transaction,
  version: {
    organizationId: string;
    actor: AuditRecord["actor"];
    /** The application the recommendation belongs to, which is also its case. */
    applicationId: string;
    title: string;
    roundId: string;
    revision: number;
    applicationVersion: number | null;
    recordedAt?: Date;
  },
) =>
  recordRecommendationAuditEvent(tx, {
    organizationId: version.organizationId,
    actor: version.actor,
    action: recommendationAuditActions.recorded,
    ...(version.recordedAt === undefined ? {} : { recordedAt: version.recordedAt }),
    target: {
      type: "recommendation",
      id: version.applicationId,
      revision: version.revision,
      name: version.title,
    },
    context: { roundId: version.roundId, applicationId: version.applicationId },
    details: { applicationVersion: version.applicationVersion },
  });
