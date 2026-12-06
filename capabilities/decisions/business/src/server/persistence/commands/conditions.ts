import { eq } from "drizzle-orm";

import { applicationCases } from "@merit/applications/schema";
import type { Transaction } from "@merit/db";
import { actorProvenance, type Actor } from "@merit/identity";

import { decisionAuditActions } from "../../../domain/audit-actions";
import { decisionConditionConfirmations } from "../schema";
import { recordDecisionAuditEvent } from "./audit-events";
import { readDecisionState } from "./decisions";

type ConfirmationTarget = { organizationId: string; caseId: string; roundId: string };

type AuditActor = Parameters<typeof recordDecisionAuditEvent>[1]["actor"];

/** Records the confirmation once, with its audit event, dated now unless `confirmedAt` is given. */
const writeConditionConfirmation = async (
  tx: Transaction,
  access: ConfirmationTarget,
  confirmation: { revision: number; actor: AuditActor; confirmedAt?: Date },
) => {
  const [confirmed] = await tx
    .insert(decisionConditionConfirmations)
    .values({
      caseId: access.caseId,
      decisionRevision: confirmation.revision,
      ...(confirmation.confirmedAt ? { confirmedAt: confirmation.confirmedAt } : {}),
    })
    .onConflictDoNothing()
    .returning();
  if (confirmed) {
    const [application] = await tx
      .select({ title: applicationCases.searchTitle })
      .from(applicationCases)
      .where(eq(applicationCases.id, access.caseId));
    await recordDecisionAuditEvent(tx, {
      organizationId: access.organizationId,
      actor: confirmation.actor,
      action: decisionAuditActions.conditionsConfirmed,
      target: {
        type: "decision",
        id: access.caseId,
        revision: confirmation.revision,
        name: application?.title,
      },
      context: { roundId: access.roundId, applicationId: access.caseId },
      recordedAt: confirmed.confirmedAt,
    });
  }
  return confirmed !== undefined;
};

export const recordConditionConfirmation = async (
  tx: Transaction,
  actor: Actor,
  name: string | null,
  access: ConfirmationTarget,
  revision: number,
) => {
  await writeConditionConfirmation(tx, access, {
    revision,
    actor: { userId: actor.userId, name, provenance: actorProvenance(actor) },
  });
};

/**
 * A dated confirmation that a prepared Fund with conditions decision's conditions were met,
 * through the rules a person's confirmation meets: the round is still open, the application is not
 * withdrawn, and the current decision funds with conditions and was recorded before the confirmation. The actor is credited by their user name.
 */
export const confirmPreparedConditions = async (
  tx: Transaction,
  value: { organizationId: string; caseId: string; actorUserId: string; confirmedAt: Date },
) => {
  const state = await readDecisionState(tx, value.organizationId, value.caseId);
  if (state?.roundEnded) {
    throw new Error("The prepared round has already ended.");
  }
  if (state?.withdrawn) {
    throw new Error("The prepared application was withdrawn.");
  }
  if (state?.current?.outcome !== "Fund with conditions") {
    throw new Error("The prepared decision to confirm does not fund with conditions.");
  }
  if (value.confirmedAt < new Date(state.current.recordedAt)) {
    throw new Error("Prepared conditions cannot be confirmed before the decision was recorded.");
  }
  const written = await writeConditionConfirmation(
    tx,
    { organizationId: value.organizationId, caseId: value.caseId, roundId: state.roundId },
    {
      revision: state.decisionRevision,
      actor: { userId: value.actorUserId, provenance: null },
      confirmedAt: value.confirmedAt,
    },
  );
  if (!written) {
    throw new Error("The prepared conditions were already confirmed.");
  }
};
