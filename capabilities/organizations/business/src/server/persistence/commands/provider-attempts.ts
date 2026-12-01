import { sql } from "drizzle-orm";

import type { DatabaseRunner, Transaction } from "@merit/db";

import type {
  ProviderAttemptIdentity,
  ProviderAttemptResult,
} from "../../../domain/provider-attempt";

/** Insert only claim fields, in the same transaction that authorizes the worker to dispatch. */
export const prepareProviderAttempt = async (
  tx: Transaction,
  identity: ProviderAttemptIdentity,
) => {
  await tx.execute(sql`
    INSERT INTO ai_provider_attempts
      (organization_id, attempt_id, feature, conversation_id, turn_number, run_id, requested_model)
    VALUES (${identity.organizationId}, ${identity.attemptId}, ${identity.feature},
      ${identity.conversationId ?? null}, ${identity.turnNumber ?? null}, ${identity.runId ?? null},
      ${identity.requestedModel})`);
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
      ${result.returnedModel ?? null}
    )`),
  );
};
