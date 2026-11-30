import { randomUUID } from "node:crypto";

import { isSlowTool } from "@merit/mcp/assistant";

import { change, type Access, type Stored } from "./access.server";
import { deliverNext, settleStopped, unsettledDelivery } from "./delivery.server";
import {
  applyDecision,
  executeNext,
  failNext,
  nextAction,
  prepareDeferred,
} from "./dispatch.server";
import { executeSlow, settleStoppedClaim, stoppedClaim } from "./execution.server";
import { beginModelRequest, endModelRequest } from "./model-request.server";
import { observationTool } from "./observation.server";
import type { AssistantModel } from "./openai.server";
import { conversationState } from "./state";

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

const budgetMessage = "This workspace has reached its Merit AI limit. Ask again later.";

const finishAdmission = async (
  access: Access,
  attempt: string,
  admissionId: string | undefined,
  update: Parameters<Access["locked"]>[1],
) => {
  const recorded = await settleAttempt(access, attempt, async (current, catalog, scope) => {
    if (admissionId) {
      await access.admission.finish(scope.tx, admissionId);
    }
    return update(current, catalog, scope);
  });
  if (!recorded && admissionId) {
    await access.finishAdmission(admissionId);
  }
  return recorded;
};

const runModel = async (
  access: Access,
  row: Stored,
  model: AssistantModel,
  cancellation?: AbortSignal,
) => {
  const id = randomUUID();
  // `wait` writes nothing. `refused` wrote the failure and the step is done. The request is
  // sent only after this transaction commits, so a rollback cannot forget an admission the
  // provider has already accepted.
  const work: {
    reply?: ReturnType<AssistantModel>;
    admissionId?: string;
    messages?: Parameters<AssistantModel>[0];
    tools?: Parameters<AssistantModel>[1];
    note?: string;
    settled: "call" | "wait" | "refused";
  } = { settled: "wait" };

  try {
    const claimed = await access.locked(row, async (state, catalog, scope) => {
      if (state.steps >= 24) {
        state.error =
          "This turn reached its investigation limit. Ask a follow-up question to continue.";
        return change(state, "failed");
      }
      const tools = state.partialFailure ? [] : await catalog.list();
      const admitted = await access.admission.admit(scope.tx, {
        organizationId: scope.organizationId,
        userId: scope.userId,
        kind: "assistant_step",
      });
      if (!admitted.ok) {
        if (admitted.reason === "in_flight") {
          return null;
        }
        work.settled = "refused";
        state.error = budgetMessage;
        return change(state, "failed");
      }
      work.settled = "call";
      work.admissionId = admitted.id;
      work.messages = state.messages;
      work.tools = [...tools, observationTool];
      work.note =
        state.error ??
        (state.partialFailure
          ? "Summarize the saved outcomes and independent results."
          : undefined);
      state.steps++;
      state.modelAttempt = { id, until: Date.now() + 120_000, sent: state.messages.length };
      return change(state, "running");
    });
    if (!claimed || work.settled !== "call" || !work.messages || !work.tools) {
      return work.settled === "refused";
    }
    const request = beginModelRequest(row.id, id);
    work.reply = model(
      work.messages,
      work.tools,
      work.note,
      cancellation ? AbortSignal.any([request, cancellation]) : request,
    );
    void work.reply.catch(() => undefined);
    try {
      const decision = await work.reply;
      return await finishAdmission(access, id, work.admissionId, (current, catalog) =>
        applyDecision(current, catalog, decision),
      );
    } catch {
      await finishAdmission(access, id, work.admissionId, (current) => {
        delete current.modelAttempt;
        current.error = "The assistant could not complete this step. Ask again to continue.";
        return change(current, "failed");
      });
      return false;
    }
  } finally {
    endModelRequest(row.id, id);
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
  if (next.action.status === "approved" && isSlowTool(next.action.preview.name)) {
    return executeSlow(access, row, cancellation);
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
  // A stopped action whose worker died holds its claim until it lapses; then a review that
  // committed before the worker died is recorded, and nothing is run again.
  const orphaned = stoppedClaim(conversationState.parse(row.state));
  if (orphaned && (await settleStoppedClaim(access, row))) {
    return "progressed";
  }
  if (row.status !== "running") {
    // Stop ends all work except recording how an email already sent settles. No model call, no
    // new action: the step only asks where the message stands.
    return unsettled || orphaned ? "waiting" : "finished";
  }
  return (await step(access, row, model, cancellation)) ? "progressed" : "waiting";
};

export const runTurn = async (access: Access, model: AssistantModel) => {
  let outcome: TurnStep;
  do {
    outcome = await advanceTurn(access, model);
  } while (outcome === "progressed");
};
