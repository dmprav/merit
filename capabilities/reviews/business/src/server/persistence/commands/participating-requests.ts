import { sql } from "drizzle-orm";

import { encodeProvenanceColumns } from "@merit/auth/persistence";
import type { Transaction } from "@merit/db";
import { actorProvenance, type Actor } from "@merit/identity";

import { reviewRequests, reviewStates } from "../schema";

type RequestAddress = { caseId: string; requestId: string };

type RequestUpdate = {
  status: "outstanding" | "cancelled";
  actor: Actor;
  name: string;
  cause?: "application_withdrawn" | "round_ended";
};

/** Callers hold the case, round, or workspace lock that serializes changes to these requests. */
export const updateParticipatingRequests = async (
  tx: Transaction,
  requests: RequestAddress[],
  { status, actor, name, cause }: RequestUpdate,
) => {
  if (!requests.length) {
    return;
  }
  const cases = requests.map(({ caseId }) => caseId);
  const ids = requests.map(({ requestId }) => requestId);
  const closed = status !== "outstanding";
  const provenance = closed ? encodeProvenanceColumns(actorProvenance(actor)) : null;
  await tx.update(reviewRequests).set({
    status,
    closedByUserId: closed ? actor.userId : null,
    closedByName: closed ? name : null,
    closedByRecordedAt: closed ? new Date() : null,
    closedByProvenanceInterface: provenance?.interfaceValue ?? null,
    closedByProvenanceClientId: provenance?.clientId ?? null,
    closedCause: closed ? (cause ?? null) : null,
  }).where(sql`(${reviewRequests.caseId}, ${reviewRequests.id}) in (
      select * from unnest(${sql.param(cases)}::text[], ${sql.param(ids)}::uuid[])
    )`);
  await tx
    .insert(reviewStates)
    .select(sql`
      select case_id, count(*)::int from unnest(${sql.param(cases)}::text[]) as targets(case_id)
      group by case_id
    `)
    .onConflictDoUpdate({
      target: reviewStates.caseId,
      set: { revision: sql`${reviewStates.revision} + excluded.revision` },
    });
};

export const updateParticipatingRequest = (
  tx: Transaction,
  { caseId, requestId, ...update }: RequestAddress & RequestUpdate,
) => updateParticipatingRequests(tx, [{ caseId, requestId }], update);
