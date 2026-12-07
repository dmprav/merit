import { lockApplicationCase } from "@merit/applications/locks";
import { decodeProvenanceColumns } from "@merit/auth/persistence";
import type { DatabaseRunner } from "@merit/db";
import type { Actor } from "@merit/identity";
import { providerAdmissionLimits } from "@merit/organizations/domain";
import { ProviderSpendLimitError } from "@merit/organizations/domain/provider-attempt";
import { writeObservedWorkspace, writeWorkspace } from "@merit/organizations/transactions";
import { setSpanAttributes, withSpan } from "@merit/telemetry";

import type { ReviewRunOutcome } from "../../api/ai-review-workflow";
import type { AiReviewRunWork } from "../../api/commands/ai-reviews";
import {
  claimAiReviewRun,
  releaseAiReviewLease,
  reviewLeaseRemainingMs,
} from "../persistence/commands/ai-review-leases";
import {
  lockRun,
  readPinnedRunBasis,
  reviewRunAddress,
  transitionRun,
} from "../persistence/commands/ai-review-runs";
import { askProvider, runAvailability, saveRun, type AiReviewDependencies } from "./ai-reviews";

/** Commit the one allowed claim before any external side effect. */
const claimRun = async (
  database: DatabaseRunner,
  work: AiReviewRunWork,
  deps: AiReviewDependencies,
  signal?: AbortSignal,
) => {
  const address = await database((db) => reviewRunAddress(db, work));
  if (!address) {
    return;
  }
  const request = { ...address, runId: work.runId };
  return database((db) =>
    writeWorkspace(db, address.userId, address.workspaceSlug, async (tx) => {
      const access = await lockApplicationCase(tx, address.userId, request);
      if (access?.organizationId !== work.organizationId) {
        return;
      }
      const run = await lockRun(tx, work);
      if (run?.state !== "queued") {
        return;
      }
      const claimed = await withSpan("ai_review.claim", async (span) => {
        const result = await claimAiReviewRun(tx, {
          organizationId: work.organizationId,
          caseId: run.caseId,
          runId: run.runId,
          userId: run.userId,
        });
        setSpanAttributes(span, {
          "merit.review.queue_age_ms": run.ageMs,
          "merit.review.admission":
            result.status === "rate_limited" ? result.reason : result.status,
        });
        return result;
      });
      if (claimed.status === "rate_limited" && claimed.reason === "in_flight") {
        return "waiting" as const;
      }
      await transitionRun(
        tx,
        work,
        ["queued"],
        claimed.status === "rate_limited" ? "failed" : "running",
        claimed.status === "rate_limited" && "retryAt" in claimed ? claimed.retryAt : undefined,
      );
      if (claimed.status !== "claimed") {
        return;
      }
      const actor: Actor = {
        userId: run.userId,
        provenance: decodeProvenanceColumns(run.provenanceInterface, run.provenanceClientId),
      };
      let attempt;
      if (deps.prepareAttempt) {
        if (
          !deps.reviewer ||
          deps.reviewer.model !== run.model ||
          deps.reviewer.provider !== run.provider ||
          (await runAvailability(tx, access, true)) !== "available" ||
          signal?.aborted
        ) {
          await releaseAiReviewLease(tx, work.organizationId, run.runId, claimed.admissionId);
          await transitionRun(tx, work, ["running"], "failed");
          return;
        }
        attempt = await deps.prepareAttempt(tx, {
          organizationId: work.organizationId,
          feature: "ai_review",
          runId: run.runId,
          attemptId: crypto.randomUUID(),
          requestedModel: run.model,
        });
      }
      return { actor, request, attempt, admissionId: claimed.admissionId };
    }),
  );
};

/** Bound the call by the lease as the database measured it, not by this process's clock. */
const reviewLeaseDeadline = (remainingMs: number, signal?: AbortSignal) => {
  const lease = new AbortController();
  const timer = setTimeout(() => lease.abort(), remainingMs);
  timer.unref();
  return {
    signal: signal ? AbortSignal.any([signal, lease.signal]) : lease.signal,
    stop: () => clearTimeout(timer),
  };
};

/** Starting the request shares a lock with revocation. Return the promise inside the handoff
 * so that the transaction commits before the worker waits for the provider's response. */
const sendClaimedRun = async (
  database: DatabaseRunner,
  work: AiReviewRunWork,
  claim: Exclude<Awaited<ReturnType<typeof claimRun>>, "waiting" | undefined>,
  reviewer: AiReviewDependencies["reviewer"],
  signal?: AbortSignal,
) => {
  let response: ReturnType<typeof askProvider> | undefined;

  let stopLease = () => {};

  try {
    const sent = await database((db) =>
      writeWorkspace(db, claim.actor.userId, claim.request.workspaceSlug, async (tx) => {
        const access = await lockApplicationCase(tx, claim.actor.userId, claim.request);
        if (access?.organizationId !== work.organizationId) {
          return;
        }
        const run = await lockRun(tx, work);
        if (run?.state !== "running") {
          return;
        }
        if (
          !reviewer ||
          reviewer.provider !== run.provider ||
          reviewer.model !== run.model ||
          (await runAvailability(tx, access, true)) !== "available"
        ) {
          await transitionRun(tx, work, ["running"], "failed");
          return;
        }
        const basis = await readPinnedRunBasis(tx, run);
        const remaining = await reviewLeaseRemainingMs(tx, work.organizationId, work.runId);
        if (
          !basis ||
          signal?.aborted ||
          remaining === undefined ||
          remaining < providerAdmissionLimits.providerTimeoutMs ||
          JSON.stringify(basis.input).length > providerAdmissionLimits.reviewInputCharacters
        ) {
          await transitionRun(tx, work, ["running"], "failed");
          return;
        }
        const deadline = reviewLeaseDeadline(remaining, signal);
        stopLease = deadline.stop;
        response = askProvider(reviewer, basis, deadline.signal, claim.attempt);
        const completed = response.catch(() => undefined);
        if (claim.attempt?.dispatched) {
          await Promise.race([claim.attempt.dispatched, completed]);
        }
        return { basis, reviewer, signal: deadline.signal, response };
      }),
    );
    if (!sent) {
      return;
    }
    const { response: pending, ...run } = sent;
    return { ...run, output: await pending };
  } finally {
    // Keep the lease deadline until the provider answers, including when the handoff transaction
    // fails after the request has already started.
    try {
      if (response) {
        await response;
      } else {
        await claim.attempt?.finish("not_sent");
      }
    } finally {
      stopLease();
    }
  }
};

export const executeAiReviewRun = async (
  database: DatabaseRunner,
  work: AiReviewRunWork,
  deps: AiReviewDependencies,
  signal?: AbortSignal,
): Promise<ReviewRunOutcome> => {
  const claim = await claimRun(database, work, deps, signal);
  if (!claim || claim === "waiting") {
    return claim;
  }

  const release = () =>
    database((db) =>
      writeWorkspace(db, claim.actor.userId, claim.request.workspaceSlug, (tx) =>
        releaseAiReviewLease(tx, work.organizationId, work.runId, claim.admissionId),
      ),
    );

  try {
    const sent = await sendClaimedRun(database, work, claim, deps.reviewer, signal);
    if (!sent) {
      return;
    }
    const { actor, request } = claim;
    const { basis, reviewer, signal: requestSignal, output } = sent;
    await database((db) =>
      writeObservedWorkspace(db, actor, request, deps.onSaved, async (tx, changed) => {
        const access = await lockApplicationCase(tx, actor.userId, request);
        if (!access || access.organizationId !== work.organizationId) {
          return;
        }
        const run = await lockRun(tx, work);
        if (run?.state !== "running") {
          return;
        }
        if (output instanceof ProviderSpendLimitError) {
          await transitionRun(tx, work, ["running"], "failed", output.retryAt);
          return;
        }
        if (
          !output ||
          requestSignal.aborted ||
          (await runAvailability(tx, access, true)) !== "available"
        ) {
          await transitionRun(
            tx,
            work,
            ["running"],
            requestSignal.aborted ? "unconfirmed" : "failed",
          );
          return;
        }
        const saved = await saveRun(
          tx,
          { actor, request },
          { access, reviewer, signal: requestSignal },
          basis,
          output,
        );
        if (!saved || "stopped" in saved) {
          await transitionRun(tx, work, ["running"], saved ? "unconfirmed" : "failed");
          return;
        }
        await transitionRun(tx, work, ["running"], "saved");
        if (saved.created) {
          changed(work.organizationId, access.organizationKind, {
            applicationId: request.publicId,
            prior: saved.prior,
          });
        }
      }),
    );
  } finally {
    await release();
  }
};

/** Fence any unsettled run when its workflow ends. A stale worker that later returns cannot
 * commit its response once this transition wins the application lock. */
export const settleInterruptedAiReviewRun = async (
  database: DatabaseRunner,
  work: AiReviewRunWork,
) => {
  const address = await database((db) => reviewRunAddress(db, work));
  if (!address) {
    return;
  }
  await database((db) =>
    writeWorkspace(db, address.userId, address.workspaceSlug, async (tx) => {
      const access = await lockApplicationCase(tx, address.userId, address);
      if (access?.organizationId === work.organizationId) {
        await transitionRun(tx, work, ["queued"], "failed");
        await transitionRun(tx, work, ["running"], "unconfirmed");
      }
    }),
  );
};
