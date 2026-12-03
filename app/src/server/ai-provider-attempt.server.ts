import { createHash } from "node:crypto";

import type { DatabaseRunner, Transaction } from "@merit/db";
import type {
  ProviderAttempt,
  ProviderAttemptIdentity,
  ProviderAttemptResult,
} from "@merit/organizations/domain/provider-attempt";
import {
  prepareProviderAttempt,
  reserveProviderSpend,
  settleProviderAttempt,
} from "@merit/organizations/server/provider-attempts";
import { reportError } from "@merit/telemetry/errors";

import type { AiProviderConfig } from "./runtime-config.server";

export type AiProviderStart = Omit<ProviderAttemptIdentity, "organizationId" | "provider"> & {
  provider: AiProviderConfig["provider"];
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
        provider: start.provider,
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
  reserve: ProviderAttempt["reserve"] = async () => {},
): ProviderAttempt => {
  const { feature, requestedModel, attemptId, conversationId, turnNumber, runId } = identity;
  const metadata: Partial<ProviderAttemptResult> = {};
  let start: AiProviderStart | undefined;
  let started = 0;
  let completed: ReturnType<Observer>;
  let settlement: Promise<void> | undefined;
  let signalDispatch!: () => void;
  const dispatched = new Promise<void>((resolve) => {
    signalDispatch = resolve;
  });
  const provider = identity.provider === "anthropic" ? "Anthropic" : "OpenAI";
  return {
    reserve,
    provider,
    dispatched,
    start() {
      signalDispatch();
      started = performance.now();
      start = {
        workspaceKey: createHash("sha256").update(identity.organizationId).digest("hex"),
        provider,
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
      signalDispatch();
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

export const prepareAiAttempt = async (
  database: DatabaseRunner,
  tx: Transaction,
  input: ProviderAttemptIdentity,
  provider: AiProviderConfig["provider"],
) => {
  const identity: ProviderAttemptIdentity = {
    ...input,
    provider: provider === "Anthropic" ? "anthropic" : "openai",
  };
  await prepareProviderAttempt(tx, identity);
  return observeProviderAttempt(
    identity,
    (result) => settleProviderAttempt(database, identity, result),
    (estimate) => reserveProviderSpend(database, identity, estimate),
  );
};
