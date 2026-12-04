import { eq } from "drizzle-orm";

import { applicationCases } from "@merit/applications/schema";
import type { Transaction } from "@merit/db";
import { actorProvenance, type Actor } from "@merit/identity";

import { decisionAuditActions } from "../../../domain/audit-actions";
import { decisionConditionConfirmations } from "../schema";
import { recordDecisionAuditEvent } from "./audit-events";

export const recordConditionConfirmation = async (
  tx: Transaction,
  actor: Actor,
  name: string | null,
  access: { organizationId: string; caseId: string; roundId: string },
  revision: number,
) => {
  const [confirmation] = await tx
    .insert(decisionConditionConfirmations)
    .values({
      caseId: access.caseId,
      decisionRevision: revision,
    })
    .onConflictDoNothing()
    .returning();
  if (confirmation) {
    const [application] = await tx
      .select({ title: applicationCases.searchTitle })
      .from(applicationCases)
      .where(eq(applicationCases.id, access.caseId));
    await recordDecisionAuditEvent(tx, {
      organizationId: access.organizationId,
      actor: { userId: actor.userId, name, provenance: actorProvenance(actor) },
      action: decisionAuditActions.conditionsConfirmed,
      target: { type: "decision", id: access.caseId, revision, name: application?.title },
      context: { roundId: access.roundId, applicationId: access.caseId },
      recordedAt: confirmation.confirmedAt,
    });
  }
};
