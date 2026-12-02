import { and, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";

import { materialVersionSchema } from "@merit/applications/domain";
import { readMaterialVersionRecord } from "@merit/applications/scope";
import type { Database, Transaction } from "@merit/db";
import { criteriaVersionSchema, reviewCriteriaSchema } from "@merit/rounds/domain";
import { criteriaVersionKey, readCriteriaByVersionsMap } from "@merit/rounds/scope";

import { aiReviewInput, type AiReviewRunWork } from "../../domain/ai-review";
import { readSavedRun } from "./ai-reviews";
import { aiReviewRuns } from "./schema";

export type StoredRun = typeof aiReviewRuns.$inferSelect;

const active = ["queued", "running"] as const;

const address = (work: AiReviewRunWork) =>
  and(eq(aiReviewRuns.organizationId, work.organizationId), eq(aiReviewRuns.runId, work.runId));

export const findRun = async (tx: Transaction, work: AiReviewRunWork) =>
  (await tx.select().from(aiReviewRuns).where(address(work)))[0];

export const lockRun = async (tx: Transaction, work: AiReviewRunWork) =>
  (await tx.select().from(aiReviewRuns).where(address(work)).for("update"))[0];

export const insertRun = async (
  tx: Transaction,
  run: Omit<typeof aiReviewRuns.$inferInsert, "recordedAt">,
) =>
  (
    await tx
      .insert(aiReviewRuns)
      .values({ ...run, recordedAt: sql`clock_timestamp()` })
      .onConflictDoNothing()
      .returning()
  )[0];

export const transitionRun = async (
  tx: Transaction,
  work: AiReviewRunWork,
  from: StoredRun["state"][],
  to: StoredRun["state"],
  retryAt?: string,
) =>
  (
    await tx
      .update(aiReviewRuns)
      .set({ state: to, retryAt: retryAt ? new Date(retryAt) : null })
      .where(and(address(work), inArray(aiReviewRuns.state, from)))
      .returning({
        ...getTableColumns(aiReviewRuns),
        ageMs: sql<number>`extract(epoch from (clock_timestamp() - ${aiReviewRuns.recordedAt}))::float8 * 1000`,
      })
  )[0];

/** Read run activity beside the application's saved reviews in the same authorized snapshot. */
export const readCaseReviewRuns = async (db: Database, organizationId: string, caseId: string) => {
  const forCase = and(
    eq(aiReviewRuns.organizationId, organizationId),
    eq(aiReviewRuns.caseId, caseId),
  );
  const newest = [desc(aiReviewRuns.recordedAt), aiReviewRuns.runId];
  const summary = {
    runId: aiReviewRuns.runId,
    state: aiReviewRuns.state,
    retryAt: aiReviewRuns.retryAt,
  };
  const [activeRows, [latest]] = await Promise.all([
    db
      .select(summary)
      .from(aiReviewRuns)
      .where(and(forCase, inArray(aiReviewRuns.state, active)))
      .orderBy(...newest),
    db
      .select(summary)
      .from(aiReviewRuns)
      .where(forCase)
      .orderBy(...newest)
      .limit(1),
  ]);
  return {
    activeAiReviewRuns: activeRows.flatMap(({ runId, state }) =>
      state === "queued" || state === "running" ? [{ runId, state }] : [],
    ),
    latestReviewOutcome:
      latest &&
      (latest.state === "failed" || latest.state === "cancelled" || latest.state === "unconfirmed")
        ? {
            runId: latest.runId,
            state: latest.state,
            ...(latest.retryAt && { retryAt: latest.retryAt.toISOString() }),
          }
        : null,
  };
};

export const listPendingAiReviewRuns = async (db: Database, after?: AiReviewRunWork, limit = 100) =>
  (
    await db.execute<AiReviewRunWork>(
      sql`select * from merit_pending_ai_review_runs(${after?.organizationId ?? null},${after?.runId ?? null},${limit})`,
    )
  ).rows;

export const reviewRunAddress = async (db: Database, work: AiReviewRunWork) =>
  (
    await db.execute<{ userId: string; workspaceSlug: string; publicId: string }>(
      sql`select * from merit_ai_review_run_address(${work.organizationId},${work.runId})`,
    )
  ).rows[0];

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

export const readRunResult = async (
  tx: Transaction,
  organizationId: string,
  request: { publicId: string; runId: string },
  run?: StoredRun,
) => {
  if (run && run.caseId !== request.publicId) {
    return { status: "not_found" } as const;
  }
  if (run && run.state !== "saved") {
    return {
      status: "ok",
      run: {
        runId: run.runId,
        state: run.state,
        ...(run.retryAt && { retryAt: run.retryAt.toISOString() }),
      },
    } as const;
  }
  // Seeded and historical reviews are also recoverable by identity.
  return (await readSavedRun(tx, organizationId, request)) ?? ({ status: "not_found" } as const);
};
