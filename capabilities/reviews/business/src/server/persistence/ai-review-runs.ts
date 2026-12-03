import { and, desc, eq, inArray } from "drizzle-orm";

import type { Database, Transaction } from "@merit/db";

import type { AiReviewRunWork } from "../../domain/ai-review/ai-review";
import { readSavedRun } from "./ai-reviews";
import { aiReviewRuns } from "./schema";

export type StoredRun = typeof aiReviewRuns.$inferSelect;

const active = ["queued", "running"] as const;

export const runAddressFilter = (work: AiReviewRunWork) =>
  and(eq(aiReviewRuns.organizationId, work.organizationId), eq(aiReviewRuns.runId, work.runId));

export const findRun = async (tx: Transaction, work: AiReviewRunWork) =>
  (await tx.select().from(aiReviewRuns).where(runAddressFilter(work)))[0];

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
