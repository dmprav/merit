import { randomUUID } from "node:crypto";

import type { ProviderAttempt } from "@merit/organizations/domain/provider-attempt";
import { reportError } from "@merit/telemetry/errors";

import { change, type Access, type Stored } from "./access.server";
import { deliverNext, settleStopped, unsettledDelivery } from "./delivery.server";
import {
  applyDecision,
  applyReceipt,
  executeNext,
  failNext,
  nextAction,
  prepareDeferred,
} from "./dispatch.server";
import { watchModelRequest } from "./model-request.server";
import { observationTool } from "./observation.server";
import type { AssistantModel } from "./openai.server";
import { conversationState, type ConversationState } from "./state";

/**
 * Record how a model request ended while its attempt is still the live one. The row read when the
 * request started is stale once anything else saves the conversation (an old stopped action
 * settling, an unrelated write), so read it again under each lost revision race instead of
 * dropping the reply. Stop and a new turn clear the attempt, so a request that is no longer the
 * live one records nothing.
 */
const settleAttempt = async (
  access: Access,
  attempt: string,
  update: Parameters<Access["locked"]>[1],
) => {
  for (;;) {
    const row = await access.read();
    if (
      !row ||
      row.status !== "running" ||
      conversationState.parse(row.state).modelAttempt?.id !== attempt
    ) {
      return false;
    }
    if (await access.locked(row, update)) {
      return true;
    }
    if (!(await access.consent())) {
      return false;
    }
  }
};

const settleDecision = async (
  access: Access,
  id: string,
  decision: Awaited<ReturnType<AssistantModel>>,
) => {
  let rejectedCitation = false;
  const settled = await settleAttempt(access, id, async (current, catalog) => {
    const updated = await applyDecision(current, catalog, decision);
    rejectedCitation = decision.kind !== "calls" && updated.status === "running";
    return updated;
  });
  if (settled && rejectedCitation) {
    reportError(new Error(), {
      surface: "server",
      operation: "assistant.verifyAnswer",
      tags: { provider: "OpenAI", providerOutcome: "unverifiable_citation" },
    });
  }
  return settled;
};

const failModelAttempt = (state: ConversationState) => {
  delete state.modelAttempt;
  state.error = "The assistant could not complete this step. Ask again to continue.";
  return change(state, "failed");
};

const runModel = async (
  access: Access,
  row: Stored,
  model: AssistantModel,
  cancellation?: AbortSignal,
) => {
  const id = randomUUID();
  let attempt: ProviderAttempt | undefined;
  let request: ReturnType<typeof watchModelRequest> | undefined;
  let reply: ReturnType<AssistantModel> | undefined;
  const claimed = await access.locked(row, async (state, _catalog, prepare) => {
    if (state.steps >= 24) {
      state.error =
        "This turn reached its investigation limit. Ask a follow-up question to continue.";
      return change(state, "failed");
    }
    attempt = await prepare(id);
    state.steps++;
    state.modelAttempt = { id, until: Date.now() + 120_000, sent: state.messages.length };
    return change(state, "running");
  });
  if (claimed?.status !== "running") {
    return false;
  }
  try {
    // Recheck the live claim and consent under the lock after committing the accounting row.
    await settleAttempt(access, id, async (state, catalog) => {
      const tools = state.partialFailure ? [] : await catalog.list();
      request = watchModelRequest(() => access.hasCurrentModelAttempt(id), cancellation);
      const { signal } = request;
      reply = model(
        state.messages,
        [...tools, observationTool],
        state.error ??
          (state.partialFailure
            ? "Summarize the saved outcomes and independent results."
            : undefined),
        signal,
        attempt,
      ).then(
        async (decision) => {
          await attempt?.finish("succeeded");
          signal.throwIfAborted();
          return decision;
        },
        async (error: unknown) => {
          await attempt?.finish("invalid_response");
          throw error;
        },
      );
      void reply.catch(() => undefined);
      if (state.modelAttempt) {
        state.modelAttempt.sent = state.messages.length;
      }
      return change(state, "running");
    });
    if (!reply) {
      return false;
    }
    try {
      const decision = await reply;
      return await settleDecision(access, id, decision);
    } catch {
      await settleAttempt(access, id, failModelAttempt);
      return false;
    }
  } finally {
    // Even a failed dispatch transaction may have sent a request. Let its accounting finish.
    if (reply) {
      await reply.catch(() => undefined);
    } else {
      await attempt?.finish("not_sent");
      await settleAttempt(access, id, (current) => {
        delete current.modelAttempt;
        current.steps--;
        return change(current, "running");
      });
    }
    request?.close();
  }
};

const step = async (
  access: Access,
  row: Stored,
  model: AssistantModel,
  cancellation?: AbortSignal,
) => {
  const state = conversationState.parse(row.state);
  if (state.modelAttempt && state.modelAttempt.until > Date.now()) {
    return false;
  }
  const next = nextAction(state);
  if (!next) {
    if (state.deferred.length) {
      return Boolean(await access.locked(row, prepareDeferred));
    }
    return runModel(access, row, model, cancellation);
  }
  if (next.action.status === "delivering") {
    return deliverNext(access, row);
  }
  if (next.action.status === "reviewing") {
    const receipt = await access.catalog().reviewOutcome(next.action.preview);
    if (!receipt || receipt.result.status === "pending") {
      return false;
    }
    return Boolean(
      await access.locked(row, (current, tools) => {
        const found = nextAction(current);
        if (!found) {
          return change(current, row.status);
        }
        return applyReceipt(current, tools, found.group, found.action, receipt);
      }),
    );
  }
  try {
    return Boolean(await access.locked(row, executeNext));
  } catch {
    // The command and outcome shared a transaction. A committed delivery has its own ticket.
    return Boolean(await access.locked(row, failNext));
  }
};

/**
 * What one step did. `finished` means there is nothing to drive: the conversation is gone,
 * unavailable or no longer running, or consent was withdrawn; a stopped conversation finishes
 * once its started deliveries have settled.
 */
export type TurnStep = "progressed" | "waiting" | "finished";

/** Run at most one step of a running conversation. */
export const advanceTurn = async (
  access: Access,
  model: AssistantModel,
  cancellation?: AbortSignal,
): Promise<TurnStep> => {
  let row = await access.read();
  if (!row || !(await access.consent())) {
    return "finished";
  }
  // A delivery Stop left unconfirmed settles whatever the conversation does next: a new turn,
  // an approval or a finished answer must not strand it. Asking only reads the message and
  // records its outcome on that action; it never resumes the action or changes the status.
  const unsettled = Boolean(unsettledDelivery(conversationState.parse(row.state)));
  const settlement = unsettled ? await settleStopped(access, row) : "unchanged";
  if (settlement === "recorded") {
    return "progressed";
  }
  if (settlement === "saved") {
    // The read-error count was written, so the row read above is stale; step needs the new revision.
    row = await access.read();
    if (!row) {
      return "finished";
    }
  }
  if (row.status !== "running") {
    // Stop ends all work except recording how an email already sent settles. No model call, no
    // new action: the step only asks where the message stands.
    return unsettled ? "waiting" : "finished";
  }
  return (await step(access, row, model, cancellation)) ? "progressed" : "waiting";
};

export const runTurn = async (access: Access, model: AssistantModel) => {
  let outcome: TurnStep;
  do {
    outcome = await advanceTurn(access, model);
  } while (outcome === "progressed");
};
