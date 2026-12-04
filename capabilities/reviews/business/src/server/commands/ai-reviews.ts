import type { lockApplicationCase } from "@merit/applications/locks";
import type { Transaction } from "@merit/db";
import { actorProvenance, type Actor } from "@merit/identity";
import type { WorkspaceChangeObserver } from "@merit/organizations/domain";
import {
  ProviderSpendLimitError,
  type ProviderAttempt,
  type ProviderAttemptSource,
} from "@merit/organizations/domain/provider-attempt";

import type { AiReviewRunRequest } from "../../api/commands/ai-reviews";
import {
  aiReviewAvailability,
  aiReviewPrior,
  aiReviewOutputJsonSchema,
  verifyAiReviewOutput,
  wholeApplicationTitle,
  type AiReviewer,
  type AiReviewOutput,
} from "../../domain/ai-review/ai-review";
import { aiReviewInstructions } from "../../domain/ai-review/ai-review-prompt";
import { reviewAuditActions } from "../../domain/audit-actions";
import { readAiReviewByRun, readCurrentAiReviewBasis } from "../persistence/ai-reviews";
import type { readPinnedRunBasis } from "../persistence/commands/ai-review-runs";
import {
  insertAiReview,
  readAiReviewConsent,
  readLatestAiReviewBasis,
} from "../persistence/commands/ai-reviews";
import { recordReviewAuditEvent } from "../persistence/commands/audit-events";

export type AiReviewDependencies = {
  /** Absent when this server has no provider configured. */
  reviewer?: AiReviewer;
  prepareAttempt?: (tx: Transaction, source: ProviderAttemptSource) => Promise<ProviderAttempt>;
  onSaved?: WorkspaceChangeObserver;
};

/** The freshness of the latest run already saved for the application, read before a new one is inserted. */
const readPrior = async (tx: Transaction, organizationId: string, caseId: string) => {
  const current = await readCurrentAiReviewBasis(tx, organizationId, caseId);
  return current
    ? aiReviewPrior(await readLatestAiReviewBasis(tx, organizationId, caseId), current)
    : ("none" as const);
};

type Access = NonNullable<Awaited<ReturnType<typeof lockApplicationCase>>>;

export const runAvailability = async (
  tx: Transaction,
  access: Access,
  providerConfigured: boolean,
) =>
  aiReviewAvailability({
    roundEnded: access.roundEnded,
    workspaceKind: access.organizationKind,
    withdrawn: access.withdrawn,
    providerConfigured,
    consent: await readAiReviewConsent(tx, access.organizationId),
  });

type RunBasis = NonNullable<Awaited<ReturnType<typeof readPinnedRunBasis>>>;

/** Ask the provider and verify its reply against exactly what it was sent. Any doubt is a failed run. */
export const askProvider = async (
  reviewer: AiReviewer,
  basis: RunBasis,
  signal: AbortSignal,
  attempt?: ProviderAttempt,
) => {
  let reply: unknown;
  try {
    reply = await reviewer.review({
      attempt,
      instructions: aiReviewInstructions,
      input: basis.input,
      outputSchema: aiReviewOutputJsonSchema,
      signal,
    });
  } catch (error) {
    if (error instanceof ProviderSpendLimitError) {
      return error;
    }
    await attempt?.finish("invalid_response");
    return undefined;
  }
  const verified = verifyAiReviewOutput(basis.input, reply);
  await attempt?.finish(verified.ok ? "succeeded" : verified.error);
  return verified.ok ? verified.output : undefined;
};

/** Save the run against the basis it read, with its audit event, under the caller's transaction. */
export const saveRun = async (
  tx: Transaction,
  { actor, request }: { actor: Actor; request: AiReviewRunRequest },
  { access, reviewer, signal }: { access: Access; reviewer: AiReviewer; signal: AbortSignal },
  basis: RunBasis,
  output: AiReviewOutput,
) => {
  const prior = await readPrior(tx, access.organizationId, request.publicId);
  // The save may have waited on the case lock; a Stop that arrived meanwhile saves nothing.
  if (signal.aborted) {
    return { stopped: true } as const;
  }
  const id = await insertAiReview(tx, {
    organizationId: access.organizationId,
    runId: request.runId,
    caseId: request.publicId,
    applicationVersion: basis.applicationVersion,
    roundId: basis.roundId,
    criteriaVersion: basis.criteriaVersion,
    provider: reviewer.provider,
    model: reviewer.model,
    runBy: { userId: access.actor.userId, name: access.actor.name ?? access.actor.email ?? "" },
    provenance: actorProvenance(actor),
    titles:
      basis.criteria.length === 0
        ? [wholeApplicationTitle]
        : basis.criteria.map((value) => value.title),
    output,
  });
  if (!id) {
    // A concurrent run with this identity saved first; its review is the answer.
    const winner = await readAiReviewByRun(tx, access.organizationId, request.runId);
    return winner?.caseId === request.publicId
      ? ({
          created: false,
        } as const)
      : undefined;
  }
  await recordReviewAuditEvent(tx, {
    organizationId: access.organizationId,
    actor: {
      userId: access.actor.userId,
      name: access.actor.name,
      provenance: actorProvenance(actor),
    },
    action: reviewAuditActions.aiReviewRecorded,
    target: { type: "ai_review", id, revision: null, name: basis.input.application.title },
    context: { roundId: basis.roundId, applicationId: request.publicId },
    details: {
      provider: reviewer.provider,
      model: reviewer.model,
      applicationVersion: basis.applicationVersion,
      criteriaVersion: basis.criteriaVersion,
      position: output.position,
    },
  });
  return {
    created: true,
    prior,
  } as const;
};

/** What the caller was shown must be what is sent: either version having moved on refuses the run. */
export const differsFromExpected = (
  request: AiReviewRunRequest,
  basis: { applicationVersion: number; criteriaVersion: number },
) =>
  (request.expectedApplicationVersion !== undefined &&
    request.expectedApplicationVersion !== basis.applicationVersion) ||
  (request.expectedCriteriaVersion !== undefined &&
    request.expectedCriteriaVersion !== basis.criteriaVersion);
