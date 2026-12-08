import type { Transaction } from "@merit/db";
import { actorProvenance, type Actor } from "@merit/identity";

import type { reviewAuditActions } from "../../../domain/audit-actions";
import { recordReviewAuditEvent, type ReviewAuditRecord } from "./audit-events";

/** One review-request fact: created or cancelled, with the case it belongs to. */
export const reviewRequestEvent = (input: {
  action: typeof reviewAuditActions.requestCreated | typeof reviewAuditActions.requestCancelled;
  organizationId: string;
  actor: Actor;
  name: string | null;
  request: {
    id: string;
    reviewer: string;
    contactId: string;
    applicationVersion: number;
    criteriaVersion: number;
  };
  revision: number;
  owner: { caseId: string; title: string; roundId: string };
  replacesId?: string | null;
  /** Why a manager did not close the request, when something else did. */
  cause?: "application_withdrawn" | "round_ended";
}): ReviewAuditRecord => ({
  organizationId: input.organizationId,
  actor: {
    userId: input.actor.userId,
    name: input.name,
    provenance: actorProvenance(input.actor),
  },
  action: input.action,
  target: {
    type: "review_request",
    id: input.request.id,
    revision: input.revision,
    name: input.owner.title,
  },
  context: { roundId: input.owner.roundId, applicationId: input.owner.caseId },
  details: {
    reviewer: input.request.reviewer,
    contactId: input.request.contactId,
    applicationVersion: input.request.applicationVersion,
    criteriaVersion: input.request.criteriaVersion,
    replacesId: input.replacesId ?? null,
    ...(input.cause ? { cause: input.cause } : {}),
  },
});

export const recordReviewRequestEvent = (
  tx: Transaction,
  input: Parameters<typeof reviewRequestEvent>[0],
) => recordReviewAuditEvent(tx, reviewRequestEvent(input));
