import { createHash } from "node:crypto";

import type { DatabaseRunner, Transaction } from "@merit/db";
import type {
  ProviderAttempt,
  ProviderAttemptIdentity,
  ProviderAttemptResult,
} from "@merit/organizations/domain/provider-attempt";
import {
  prepareProviderAttempt,
  settleProviderAttempt,
} from "@merit/organizations/server/provider-attempts";
import { reportError } from "@merit/telemetry/errors";

export const openAiProvider = "OpenAI";

export type AiProviderStart = Omit<ProviderAttemptIdentity, "organizationId"> & {
  provider: typeof openAiProvider;
  startedAt: Date;
  workspaceKey: string;
};

export type AiProviderObservation = AiProviderStart & ProviderAttemptResult;

type Observer = (start: AiProviderStart) => ((event: AiProviderObservation) => void) | void;

let observer: Observer | null = null;

export const setAiProviderObserver = (value: Observer | null) => {
  observer = value;
};

const reportCompletion = (
  start: AiProviderStart,
  result: ProviderAttemptResult,
  completed: ReturnType<Observer>,
) => {
  try {
    completed?.({ ...start, ...result });
  } catch {
    // Diagnostics do not own durable accounting.
  }
  if (result.outcome !== "succeeded" && result.outcome !== "cancelled") {
    reportError(new Error(), {
      surface: "server",
      operation: start.feature === "ai_review" ? "aiReview.request" : "assistant.request",
      tags: {
        provider: openAiProvider,
        status: result.httpStatus,
        providerOutcome: result.outcome,
      },
    });
  }
};

/** Retry only the idempotent database update. A lost commit acknowledgement is safe to replay. */
const persistCompletion = async (
  persist: (result: ProviderAttemptResult) => Promise<void>,
  result: ProviderAttemptResult,
) => {
  try {
    await persist(result);
  } catch {
    try {
      await persist(result);
    } catch (error) {
      reportError(error, { surface: "server", operation: "aiProvider.settle" });
    }
  }
};

/** One local handle follows the committed intent through HTTP and semantic verification. */
export const observeProviderAttempt = (
  identity: ProviderAttemptIdentity,
  persist: (result: ProviderAttemptResult) => Promise<void>,
): ProviderAttempt => {
  const { feature, requestedModel, attemptId, conversationId, turnNumber, runId } = identity;
  const metadata: Partial<ProviderAttemptResult> = {};
  let start: AiProviderStart | undefined;
  let started = 0;
  let completed: ReturnType<Observer>;
  let settlement: Promise<void> | undefined;
  return {
    start() {
      started = performance.now();
      start = {
        workspaceKey: createHash("sha256").update(identity.organizationId).digest("hex"),
        provider: openAiProvider,
        feature,
        requestedModel,
        attemptId,
        conversationId,
        turnNumber,
        runId,
        startedAt: new Date(),
      };
      try {
        completed = observer?.({ ...start });
      } catch {
        // Observers cannot interrupt a provider call.
      }
    },
    record(fields) {
      Object.assign(metadata, fields);
    },
    finish(outcome) {
      if (!settlement) {
        const elapsedMs =
          metadata.elapsedMs ?? (start ? Math.round(performance.now() - started) : 0);
        const result = { ...metadata, elapsedMs, outcome };
        if (start) {
          reportCompletion(start, result, completed);
        }
        settlement = persistCompletion(persist, result);
      }
      return settlement;
    },
  };
};

export const prepareOpenAiAttempt = async (
  database: DatabaseRunner,
  tx: Transaction,
  identity: ProviderAttemptIdentity,
) => {
  await prepareProviderAttempt(tx, identity);
  return observeProviderAttempt(identity, (result) =>
    settleProviderAttempt(database, identity, result),
  );
};
