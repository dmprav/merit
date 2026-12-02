import {
  ProviderSpendLimitError,
  type ProviderAttempt,
} from "@merit/organizations/domain/provider-attempt";
import { reportError } from "@merit/telemetry/errors";

import type { AssistantDecision, AssistantModel } from "../../api/model";
import { observationTool } from "../../domain/observation";
import { unsettledDelivery, messagePosition, type ConversationState } from "../../domain/state";
import { change, type Access, type AdmissionScope, type LockedUpdate, type Stored } from "./access";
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
  update: LockedUpdate,
) => {
  let matched = false;
  const result = await access.locked("latest", intent, (state, tools, prepare, current) => {
    if (current.status !== "running" || state.modelAttempt?.id !== attempt) {
      return null;
    }
    matched = true;
    return update(state, tools, prepare, current);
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
  const settled = await settleAttempt(access, id, intent, async (current, catalog) => {
    const updated = await applyDecision(current, catalog, decision);
    rejectedCitation = decision.kind !== "calls" && updated.status === "running";
    return updated;
  });
  if (settled && rejectedCitation) {
    reportError(new Error(), {
      surface: "server",
      operation: "assistant.verifyAnswer",
      tags: { provider: provider ?? "OpenAI", providerOutcome: "unverifiable_citation" },
    });
  }
  return settled;
};

const failModelAttempt = (state: ConversationState, error: unknown) => {
  delete state.modelAttempt;
  if (error instanceof ProviderSpendLimitError) {
    state.error = error.message;
    state.retryAt = error.retryAt;
  } else {
    state.error = "The assistant could not complete this step. Ask again to continue.";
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
  access: Access,
  id: string,
  held: { admissionId?: string; attempt?: ProviderAttempt },
  state: ConversationState,
  prepare: Parameters<LockedUpdate>[2],
  scope: AdmissionScope | undefined,
) => {
  if (state.steps >= 24) {
    state.error =
      "This turn reached its investigation limit. Ask a follow-up question to continue.";
    return change(state, "failed");
  }
  if (!scope) {
    return null;
  }
  const admitted = await access.admission.admit(scope.tx, {
    organizationId: scope.organizationId,
    userId: scope.userId,
    kind: "assistant_step",
  });
  if (!admitted.ok) {
    if (admitted.reason === "in_flight") {
      return null;
    }
    state.error = budgetMessage;
    return change(state, "failed");
  }
  held.admissionId = admitted.id;
  held.attempt = await prepare(id);
  state.steps++;
  state.modelAttempt = {
    id,
    until: Date.now() + 120_000,
    sent: messagePosition(state.messages.length, state.historyWindow),
  };
  return change(state, "running");
};

const releaseAdmission = (access: Access, admissionId: string | undefined) =>
  admissionId
    ? access.locked(
        "latest",
        "conversation",
        async (_state, _catalog, _prepare, _current, scope) => {
          if (scope) {
            await access.admission.finish(scope.tx, admissionId);
          }
          return null;
        },
      )
    : undefined;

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
  const claimed = await access.locked(
    row,
    "conversation",
    (state, _catalog, prepare, _current, scope) =>
      holdModelSlot(access, id, held, state, prepare, scope),
  );
  if (claimed?.status !== "running") {
    // A refused budget writes the failure. Waiting for an in-flight slot writes nothing.
    return claimed?.status === "failed";
  }
  try {
    // Recheck the live claim and consent under the lock after committing the accounting row.
    await settleAttempt(access, id, "conversation", async (state, catalog) => {
      const tools = state.partialFailure ? [] : await catalog.list();
      cancellation?.throwIfAborted();
      request = watchModelRequest(() => access.hasCurrentModelAttempt(id), cancellation);
      const { signal, authority } = request;
      const response = model(
        state.messages,
        [...tools, observationTool],
        state.error ??
          (state.partialFailure
            ? "Summarize the saved outcomes and independent results."
            : undefined),
        signal,
        held.attempt,
        state.historyWindow,
      );
      reply = accountForReply(response, held.attempt, authority, cancellation);
      const settled = reply.catch(() => undefined);
      if (held.attempt?.dispatched) {
        // Keep consent locked until the reservation commits and the HTTP dispatch begins.
        await Promise.race([held.attempt.dispatched, settled]);
      }
      if (state.modelAttempt) {
        state.modelAttempt.sent = messagePosition(state.messages.length, state.historyWindow);
      }
      return change(state, "running");
    });
    if (!reply) {
      return false;
    }
    try {
      const decision = await reply;
      if (!decision) {
        return await settleAttempt(access, id, "conversation", (current) => {
          delete current.modelAttempt;
          return change(current, "running");
        });
      }
      return await settleDecision(access, id, decision, held.attempt?.provider);
    } catch (error) {
      await settleAttempt(access, id, "conversation", (current) =>
        failModelAttempt(current, error),
      );
      return false;
    }
  } finally {
    // Even a failed dispatch transaction may have sent a request. Let its accounting finish.
    if (reply) {
      await reply.catch(() => undefined);
    } else {
      await held.attempt?.finish("not_sent");
      await settleAttempt(access, id, "conversation", (current) => {
        delete current.modelAttempt;
        current.steps--;
        return change(current, "running");
      });
    }
    await releaseAdmission(access, held.admissionId);
    request?.close();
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
      return Boolean(await access.locked(row, lockForCalls(state.deferred), prepareDeferred));
    }
    return runModel(access, row, model, cancellation);
  }
  if (next.action.status === "delivering") {
    return deliverNext(access, row);
  }
  if (next.action.status === "reviewing") {
    const receipt = await access.catalog().reviewOutcome(next.action.preview);
    if (!receipt || receipt.kind === "pending") {
      return false;
    }
    return Boolean(
      await access.locked(row, "workspace", (current, tools) => {
        const found = nextAction(current);
        if (!found) {
          return change(current, row.status);
        }
        return applyReceipt(current, tools, found.group, found.action, receipt);
      }),
    );
  }
  try {
    return Boolean(await access.locked(row, "workspace", executeNext));
  } catch {
    // The command and outcome shared a transaction. A committed delivery has its own ticket.
    return Boolean(await access.locked(row, "conversation", failNext));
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
