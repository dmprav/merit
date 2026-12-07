import { recordAuditEvent } from "@merit/audit/server/record";
import type { Transaction } from "@merit/db";

import { decisionAuditAction, type DecisionAuditAction } from "../../../domain/audit-actions";
import type { Decision } from "../../../domain/decision";

type AuditRecord = Parameters<typeof recordAuditEvent>[1];

/** Records one of Decisions' own audit actions; the type rejects any other name. */
export const recordDecisionAuditEvent = (
  tx: Transaction,
  event: Omit<AuditRecord, "action"> & { action: DecisionAuditAction },
) => recordAuditEvent(tx, event);

/**
 * Records the event for a saved decision version: its target, case context and details, in one
 * place for a person's save and a prepared version. A prepared version passes `recordedAt` to
 * date the event when it was recorded.
 */
export const recordDecisionVersionEvent = (
  tx: Transaction,
  version: {
    organizationId: string;
    actor: AuditRecord["actor"];
    /** The application the decision belongs to, which is also the decision's case. */
    applicationId: string;
    title: string;
    roundId: string;
    revision: number;
    decision: Pick<Decision, "outcome" | "applicationVersion" | "changeExplanation">;
    recordedAt?: Date;
  },
) =>
  recordDecisionAuditEvent(tx, {
    organizationId: version.organizationId,
    actor: version.actor,
    action: decisionAuditAction(version.revision),
    ...(version.recordedAt === undefined ? {} : { recordedAt: version.recordedAt }),
    target: {
      type: "decision",
      id: version.applicationId,
      revision: version.revision,
      name: version.title,
    },
    context: { roundId: version.roundId, applicationId: version.applicationId },
    details: {
      outcome: version.decision.outcome,
      applicationVersion: version.decision.applicationVersion,
      // Activity shows an amendment's explanation where it shows other reasons.
      ...(version.decision.changeExplanation === undefined
        ? {}
        : { reason: version.decision.changeExplanation }),
    },
  });
