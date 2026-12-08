import {
  providerHandoff,
  ProviderSpendLimitError,
  providerDisplayName,
  type ProviderAttempt,
} from "@merit/organizations/domain/provider-attempt";
import { reportError } from "@merit/telemetry/errors";

import type { AssistantDecision, AssistantModel } from "../../api/model";
import type { TurnStep } from "../../api/workflow";
import { observationTool } from "../../domain/observation";
import {
  failTurn,
  unsettledDelivery,
  messagePosition,
  type ConversationState,
} from "../../domain/state";
import type { LockedTurn, LockedTurnOperation } from "../../domain/turn-execution";
import { change, type Access, type Stored } from "./access";
import { deliverNext, settleStopped } from "./delivery";
import {
  applyDecision,
  applyReceipt,
  executeNext,
  failNext,
  nextAction,
  prepareDeferred,
} from "./dispatch";
import { watchModelRequest } from "./model-request";

/**
 * Record how a model request ended while its attempt is still the live one. The row read when the
 * request started is stale once anything else saves the conversation (an old stopped action
 * settling, an unrelated write), so match the live attempt under the row lock before
 * saving the reply. Stop and a new turn clear the attempt, so a request that is no longer the
 * live one records nothing.
 */
const settleAttempt = async (
  access: Access,
  attempt: string,
  intent: "conversation" | "workspace",
  update: LockedTurnOperation,
) => {
  let matched = false;
  const result = await access.locked("latest", intent, (current, turn) => {
    if (current.status !== "running" || current.state.modelAttempt?.id !== attempt) {
      return null;
    }
    matched = true;
    return update(current, turn);
  });
  return Boolean(result && matched);
};

const lockForCalls = (calls: { name: string }[]) =>
  calls.every((call) => call.name === observationTool.name) ? "conversation" : "workspace";

const settleDecision = async (
  access: Access,
  id: string,
  decision: Awaited<ReturnType<AssistantModel>>,
  provider?: ProviderAttempt["provider"],
) => {
  let rejectedCitation = false;
  const intent = decision.kind === "calls" ? lockForCalls(decision.calls) : "conversation";
  const settled = await settleAttempt(access, id, intent, async ({ state }, { catalog }) => {
    const updated = await applyDecision(state, catalog, decision);
    rejectedCitation = decision.kind !== "calls" && updated.status === "running";
    return updated;
  });
  if (settled && rejectedCitation) {
    reportError(new Error(), {
      surface: "server",
      operation: "assistant.verifyAnswer",
      tags: {
        provider: providerDisplayName[provider ?? "openai"],
        providerOutcome: "unverifiable_citation",
      },
    });
  }
  return settled;
};

const failModelAttempt = (state: ConversationState, error: unknown) => {
  delete state.modelAttempt;
  if (error instanceof ProviderSpendLimitError && error.retryAt) {
    failTurn(state, error.message, { kind: "limit", retryAt: error.retryAt });
  } else if (error instanceof ProviderSpendLimitError) {
    // Without a time the request alone exceeds the cap, so waiting will not help.
    failTurn(state, error.message);
  } else {
    failTurn(state, "The assistant could not complete this step. Ask again to continue.");
  }
  return change(state, "failed");
};

const accountForReply = async (
  reply: ReturnType<AssistantModel>,
  attempt: ProviderAttempt | undefined,
  authority: AbortSignal,
  cancellation?: AbortSignal,
) => {
  let decision: AssistantDecision;
  try {
    decision = await reply;
  } catch (error) {
    const interrupted = cancellation?.aborted && !authority.aborted;
    await attempt?.finish(interrupted ? "cancelled" : "invalid_response");
    if (interrupted) {
      return null;
    }
    throw error;
  }
  await attempt?.finish("succeeded");
  // A worker can retire after the answer arrives. The locked save still checks ownership.
  authority.throwIfAborted();
  return decision;
};

const budgetMessage = "This workspace has reached its Merit AI limit. Ask again later.";

const holdModelSlot = async (
  id: string,
  held: { admissionId?: string; attempt?: ProviderAttempt },
  state: ConversationState,
  { prepareAttempt, admission }: LockedTurn,
) => {
  if (state.steps >= 24) {
    failTurn(
      state,
      "This turn reached its investigation limit. Ask a follow-up question to continue.",
    );
    return change(state, "failed");
  }
  const admitted = await admission.admit();
  if (!admitted.ok) {
    if (admitted.reason === "in_flight") {
      return null;
    }
    failTurn(state, budgetMessage, { kind: "limit", retryAt: admitted.retryAt });
    return change(state, "failed");
  }
  held.admissionId = admitted.id;
  held.attempt = await prepareAttempt(id);
  state.steps++;
  state.modelAttempt = {
    id,
    until: Date.now() + 120_000,
    sent: messagePosition(state.messages.length, state.historyWindow),
  };
  return change(state, "running");
};

/** Even a failed dispatch transaction may have sent a request. Let its accounting finish, then free the slot. */
const endModelRequest = async (
  access: Access,
  id: string,
  held: { admissionId?: string; attempt?: ProviderAttempt },
  reply: Promise<unknown> | undefined,
) => {
  try {
    if (reply) {
      await reply.catch(() => undefined);
    } else {
      await held.attempt?.finish("not_sent");
      await settleAttempt(access, id, "conversation", ({ state }) => {
        delete state.modelAttempt;
        state.steps--;
        return change(state, "running");
      });
    }
  } finally {
    await access.finishAdmission(held.admissionId);
  }
};

const settleModelReply = async (
  access: Access,
  id: string,
  reply: ReturnType<typeof accountForReply>,
  handoff: ReturnType<typeof providerHandoff> | undefined,
  provider?: ProviderAttempt["provider"],
) => {
  try {
    const decision = await reply;
    await handoff?.committed();
    if (!decision) {
      return await settleAttempt(access, id, "conversation", ({ state }) => {
        delete state.modelAttempt;
        return change(state, "running");
      });
    }
    return await settleDecision(access, id, decision, provider);
  } catch (error) {
    await handoff?.committed();
    await settleAttempt(access, id, "conversation", ({ state }) => failModelAttempt(state, error));
    return false;
  }
};

const runModel = async (
  access: Access,
  row: Stored,
  model: AssistantModel,
  cancellation?: AbortSignal,
) => {
  const id = crypto.randomUUID();
  const held: { admissionId?: string; attempt?: ProviderAttempt } = {};
  let request: ReturnType<typeof watchModelRequest> | undefined;
  let reply: ReturnType<typeof accountForReply> | undefined;
  const claimed = await access.locked(row, "conversation", ({ state }, turn) =>
    holdModelSlot(id, held, state, turn),
  );
  if (claimed?.status !== "running") {
    // A refused budget writes the failure. Waiting for an in-flight slot writes nothing.
    return claimed?.status === "failed";
  }
  const handoff =
    held.attempt &&
    providerHandoff(held.attempt, async (send) => {
      let sent = false;
      try {
        await settleAttempt(access, id, "conversation", () => {
          send();
          sent = true;
          return null;
        });
      } finally {
        if (sent) {
          request?.start();
        }
      }
    });
  try {
    // Recheck the live claim and consent under the lock after committing the accounting row.
    const prepared = await settleAttempt(
      access,
      id,
      "conversation",
      async ({ state }, { catalog }) => {
        const tools = state.partialFailure ? [] : await catalog.list();
        cancellation?.throwIfAborted();
        request = watchModelRequest(() => access.hasCurrentModelAttempt(id), cancellation);
        const { signal, authority } = request;
        const response = model({
          messages: state.messages,
          tools: [...tools, observationTool],
          guidance:
            state.error ??
            (state.partialFailure
              ? "Summarize the saved outcomes and independent results."
              : undefined),
          signal,
          attempt: handoff?.attempt,
          historyWindow: state.historyWindow,
        });
        reply = accountForReply(response, handoff?.attempt, authority, cancellation);
        void reply.catch(() => undefined);
        if (state.modelAttempt) {
          state.modelAttempt.sent = messagePosition(state.messages.length, state.historyWindow);
        }
        return change(state, "running");
      },
    );
    handoff?.prepared(prepared);
    if (!handoff) {
      request?.start();
    }
    return reply
      ? await settleModelReply(access, id, reply, handoff, held.attempt?.provider)
      : false;
  } finally {
    handoff?.prepared(false);
    request?.close();
    await endModelRequest(access, id, held, reply);
  }
};

const step = async (
  access: Access,
  row: Stored,
  model: AssistantModel,
  cancellation?: AbortSignal,
) => {
  const state = row.state;
  if (state.modelAttempt && state.modelAttempt.until > Date.now()) {
    return false;
  }
  const next = nextAction(state);
  if (!next) {
    if (state.deferred.length) {
      return Boolean(
        await access.locked(row, lockForCalls(state.deferred), ({ state }, { catalog }) =>
          prepareDeferred(state, catalog),
        ),
      );
    }
    return runModel(access, row, model, cancellation);
  }
  if (next.action.status === "delivering") {
    return deliverNext(access, row);
  }
  if (next.action.status === "reviewing") {
    const receipt = await access.catalog().readReviewOutcome(next.action.preview);
    if (!receipt || receipt.kind === "pending") {
      return false;
    }
    return Boolean(
      await access.locked(row, "workspace", ({ state }, { catalog }) => {
        const found = nextAction(state);
        if (!found) {
          return change(state, row.status);
        }
        return applyReceipt(state, catalog, found.group, found.action, receipt);
      }),
    );
  }
  try {
    return Boolean(
      await access.locked(row, "workspace", ({ state }, { catalog }) =>
        executeNext(state, catalog),
      ),
    );
  } catch {
    // The command and outcome shared a transaction. A committed delivery has its own ticket.
    return Boolean(await access.locked(row, "conversation", ({ state }) => failNext(state)));
  }
};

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
  const unsettled = Boolean(unsettledDelivery(row.state));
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
