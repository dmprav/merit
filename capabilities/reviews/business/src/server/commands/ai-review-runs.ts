import { lockApplicationCase } from "@merit/applications/locks";
import type { DatabaseRunner, Transaction } from "@merit/db";
import { walkKeysetPages } from "@merit/db/paging";
import { actorProvenance, type Actor } from "@merit/identity";
import { providerAdmissionLimits } from "@merit/organizations/domain";
import { lockGrantWorkspace } from "@merit/organizations/locks";
import { writeWorkspace } from "@merit/organizations/transactions";

import {
  aiReviewRunLookupSchema,
  aiReviewRunRequestSchema,
  type AiReviewRunWork,
  type AiReviewRunRequest,
  type AiReviewRunLookup,
  type AiReviewOperationResult,
} from "../../api/commands/ai-reviews";
import type { AiReviewer } from "../../domain/ai-review/ai-review";
import { readRunResult, findRun } from "../persistence/ai-review-runs";
import { readSavedRun } from "../persistence/ai-reviews";
import { reviewAdmissionRefusal } from "../persistence/commands/ai-review-leases";
import {
  listPendingAiReviewRuns,
  readPinnedRunBasis,
  insertRun,
  cancelPendingRun,
} from "../persistence/commands/ai-review-runs";
import { readAiReviewVersions } from "../persistence/commands/ai-reviews";
import { differsFromExpected, runAvailability } from "./ai-reviews";

type WorkSignal = (work: AiReviewRunWork) => Promise<unknown>;

/** Ask the worker to start workflows for committed runs that still need work. */
export const reconcileAiReviewRuns = async ({
  database,
  start,
}: {
  database: DatabaseRunner;
  start: WorkSignal;
}): Promise<void> => {
  await walkKeysetPages<AiReviewRunWork>(
    (limit, after) => database((db) => listPendingAiReviewRuns(db, after, limit)),
    async (work) => {
      await start(work);
    },
  );
};

const missing = { status: "not_found" } as const;

const reviewBudget = async (
  tx: Transaction,
  organizationId: string,
  run: Parameters<typeof readPinnedRunBasis>[1],
) => {
  const review = await readPinnedRunBasis(tx, run);
  if (
    review &&
    JSON.stringify(review.input).length > providerAdmissionLimits.reviewInputCharacters
  ) {
    return { availability: "too_large" } as const;
  }
  // The size check takes no admission lock. An oversized review waits on nothing but its case.
  const refusal = await reviewAdmissionRefusal(tx, organizationId);
  if (refusal?.reason === "hourly" || refusal?.reason === "daily") {
    return { availability: "rate_limited", retryAt: refusal.retryAt } as const;
  }
  return null;
};

export const acceptAiReviewRun = async (
  database: DatabaseRunner,
  actor: Actor,
  input: AiReviewRunRequest,
  reviewer?: Pick<AiReviewer, "provider" | "model">,
  dispatch?: WorkSignal,
): Promise<AiReviewOperationResult> => {
  const parsed = aiReviewRunRequestSchema.safeParse(input);
  if (!parsed.success) {
    return missing;
  }
  const request = parsed.data;
  const accepted = await database((db) =>
    writeWorkspace(db, actor.userId, request.workspaceSlug, async (tx) => {
      const access = await lockApplicationCase(tx, actor.userId, request);
      if (!access) {
        return { result: missing };
      }
      const work = { organizationId: access.organizationId, runId: request.runId };
      const existing = await findRun(tx, work);
      if (existing) {
        return { work, result: await readRunResult(tx, work.organizationId, request, existing) };
      }
      const previous = await readSavedRun(tx, work.organizationId, request);
      if (previous) {
        return { result: previous };
      }
      const availability = await runAvailability(tx, access, !!reviewer);
      if (availability !== "available" || !reviewer) {
        return {
          result: {
            status: "not_available",
            availability: availability === "available" ? "provider_unconfigured" : availability,
          } as const,
        };
      }
      const basis = await readAiReviewVersions(tx, work.organizationId, request.publicId);
      if (!basis) {
        return { result: missing };
      }
      if (differsFromExpected(request, basis)) {
        return { result: { status: "conflict" } as const };
      }
      const budget = await reviewBudget(tx, access.organizationId, {
        caseId: request.publicId,
        ...basis,
      });
      if (budget) {
        return { result: { status: "not_available", ...budget } as const };
      }
      const row = await insertRun(tx, {
        ...work,
        state: "queued",
        provider: reviewer.provider,
        model: reviewer.model,
        caseId: request.publicId,
        userId: actor.userId,
        provenance: actorProvenance(actor),
        roundId: basis.roundId,
        applicationVersion: basis.applicationVersion,
        criteriaVersion: basis.criteriaVersion,
      });
      return {
        work,
        result: await readRunResult(
          tx,
          work.organizationId,
          request,
          row ?? (await findRun(tx, work)),
        ),
      };
    }),
  );
  if (accepted.work && accepted.result.status === "ok" && accepted.result.run.state === "queued") {
    await dispatch?.(accepted.work);
  }
  return accepted.result;
};

export const cancelAiReviewRun = async (
  database: DatabaseRunner,
  actor: Actor,
  input: AiReviewRunLookup,
  stop?: WorkSignal,
): Promise<AiReviewOperationResult> => {
  const parsed = aiReviewRunLookupSchema.safeParse(input);
  if (!parsed.success) {
    return missing;
  }
  const request = parsed.data;
  const cancelled = await database((db) =>
    writeWorkspace(db, actor.userId, request.workspaceSlug, async (tx) => {
      // Assistant Stop holds its conversation lock. Only the exact run needs a write lock.
      const access = await lockGrantWorkspace(tx, actor.userId, request.workspaceSlug, "share");
      if (!access) {
        return { result: missing };
      }
      const work = { organizationId: access.organizationId, runId: request.runId };
      const run = await cancelPendingRun(tx, { ...work, caseId: request.publicId });
      if (run) {
        return {
          work,
          result: { status: "ok", run: { runId: run.runId, state: "cancelled" } } as const,
        };
      }
      return {
        work,
        result: await readRunResult(tx, work.organizationId, request, await findRun(tx, work)),
      };
    }),
  );
  if (
    cancelled.work &&
    cancelled.result.status === "ok" &&
    cancelled.result.run.state === "cancelled"
  ) {
    await stop?.(cancelled.work);
  }
  return cancelled.result;
};
