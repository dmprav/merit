import { sql } from "drizzle-orm";

import type { DatabaseRunner, Transaction } from "@merit/db";

import {
  ProviderSpendLimitError,
  type ProviderRequestBounds,
  type ProviderAttemptIdentity,
  type ProviderAttemptResult,
} from "../../../domain/provider-attempt";
import { reserveCostMicros, settledCostMicros } from "../../../domain/provider-spend";

/** Insert only claim fields, in the same transaction that authorizes the worker to dispatch. */
export const prepareProviderAttempt = async (
  tx: Transaction,
  identity: ProviderAttemptIdentity,
) => {
  await tx.execute(sql`
    INSERT INTO ai_provider_attempts
      (organization_id, attempt_id, feature, conversation_id, turn_number, run_id, requested_model, provider)
    VALUES (${identity.organizationId}, ${identity.attemptId}, ${identity.feature},
      ${identity.conversationId ?? null}, ${identity.turnNumber ?? null}, ${identity.runId ?? null},
      ${identity.requestedModel}, ${identity.provider ?? "openai"})`);
};

/** The worker commits this reservation before fetch, in a separate short transaction. */
export const reserveProviderSpend = async (
  database: DatabaseRunner,
  identity: ProviderAttemptIdentity,
  bounds: ProviderRequestBounds,
) => {
  const amount = reserveCostMicros(identity, bounds);
  const reservation = await database((db) =>
    db.execute<{ allowed: boolean; retry_at: string | Date | null }>(sql`
    SELECT * FROM merit_reserve_ai_spend(${identity.organizationId}, ${identity.attemptId}, ${amount})
  `),
  );
  const result = reservation.rows[0];
  if (!result) {
    throw new Error("No active provider attempt.");
  }
  if (!result.allowed) {
    throw new ProviderSpendLimitError(
      result.retry_at ? new Date(result.retry_at).toISOString() : undefined,
    );
  }
};

export const settleProviderAttempt = async (
  database: DatabaseRunner,
  identity: ProviderAttemptIdentity,
  result: ProviderAttemptResult,
) => {
  await database((db) =>
    db.execute(sql`
    SELECT merit_settle_ai_provider_attempt(
      ${identity.organizationId}, ${identity.attemptId}, ${result.outcome}, ${result.elapsedMs},
      ${result.httpStatus ?? null}, ${result.requestId ?? null}, ${result.retryAfterMs ?? null},
      ${result.inputTokens ?? null}, ${result.outputTokens ?? null}, ${result.cachedInputTokens ?? null},
      ${result.returnedModel ?? null}, ${settledCostMicros(identity, result)}
    )`),
  );
};
