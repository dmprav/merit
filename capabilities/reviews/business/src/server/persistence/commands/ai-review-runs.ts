import { and, eq, getTableColumns, inArray, sql } from "drizzle-orm";

import { materialVersionSchema } from "@merit/applications/domain";
import { readMaterialVersionRecord } from "@merit/applications/scope";
import { encodeProvenanceColumns } from "@merit/auth/persistence";
import type { Database, Transaction } from "@merit/db";
import type { Provenance } from "@merit/identity";
import { criteriaVersionSchema, reviewCriteriaSchema } from "@merit/rounds/domain";
import { criteriaVersionKey, readCriteriaByVersionsMap } from "@merit/rounds/scope";

import { aiReviewInput, type AiReviewRunWork } from "../../../domain/ai-review/ai-review";
import { runAddressFilter, type StoredRun } from "../ai-review-runs";
import { aiReviewRuns } from "../schema";

export const lockRun = async (tx: Transaction, work: AiReviewRunWork) =>
  (
    await tx
      .select({
        ...getTableColumns(aiReviewRuns),
        ageMs: sql<number>`extract(epoch from (clock_timestamp() - ${aiReviewRuns.recordedAt}))::float8 * 1000`,
      })
      .from(aiReviewRuns)
      .where(runAddressFilter(work))
      .for("update")
  )[0];

export const insertRun = async (
  tx: Transaction,
  {
    provenance,
    ...run
  }: Omit<typeof aiReviewRuns.$inferInsert, "provenanceInterface" | "provenanceClientId"> & {
    provenance: Provenance;
  },
) => {
  const { interfaceValue, clientId } = encodeProvenanceColumns(provenance);
  return (
    await tx
      .insert(aiReviewRuns)
      .values({
        ...run,
        provenanceInterface: interfaceValue,
        provenanceClientId: clientId,
        recordedAt: run.recordedAt ?? sql`clock_timestamp()`,
      })
      .onConflictDoNothing()
      .returning()
  )[0];
};

export const transitionRun = (
  tx: Transaction,
  work: AiReviewRunWork,
  from: StoredRun["state"][],
  to: StoredRun["state"],
  retryAt?: string,
) =>
  tx
    .update(aiReviewRuns)
    .set({ state: to, retryAt: retryAt ? new Date(retryAt) : null })
    .where(and(runAddressFilter(work), inArray(aiReviewRuns.state, from)));

export const cancelPendingRun = async (
  tx: Transaction,
  work: AiReviewRunWork & { caseId: string },
) => {
  const [cancelled] = await tx
    .update(aiReviewRuns)
    .set({ state: "cancelled", retryAt: null })
    .where(
      and(
        runAddressFilter(work),
        eq(aiReviewRuns.caseId, work.caseId),
        inArray(aiReviewRuns.state, ["queued", "running"]),
      ),
    )
    .returning({ runId: aiReviewRuns.runId });
  return cancelled;
};

export const reviewRunAddress = async (db: Database, work: AiReviewRunWork) =>
  (
    await db.execute<{ userId: string; workspaceSlug: string; publicId: string }>(
      sql`select * from merit_ai_review_run_address(${work.organizationId},${work.runId})`,
    )
  ).rows[0];

export const listPendingAiReviewRuns = async (
  db: Database,
  after: AiReviewRunWork | undefined,
  limit: number,
) =>
  (
    await db.execute<AiReviewRunWork>(
      sql`select * from merit_pending_ai_review_runs(${after?.organizationId ?? null},${after?.runId ?? null},${limit})`,
    )
  ).rows;

export const readPinnedRunBasis = async (
  tx: Transaction,
  run: Pick<StoredRun, "caseId" | "applicationVersion" | "roundId" | "criteriaVersion">,
) => {
  const material = await readMaterialVersionRecord(tx, run.caseId, run.applicationVersion);
  const versions = await readCriteriaByVersionsMap(tx, [
    { roundId: run.roundId, version: run.criteriaVersion },
  ]);
  const value = versions.get(criteriaVersionKey(run.roundId, run.criteriaVersion));
  if (!material || !value) {
    return undefined;
  }
  const criteria = reviewCriteriaSchema.parse(value);
  return {
    roundId: run.roundId,
    applicationVersion: materialVersionSchema.parse(run.applicationVersion),
    criteriaVersion: criteriaVersionSchema.parse(run.criteriaVersion),
    criteria,
    input: aiReviewInput(material.content, criteria),
  };
};
