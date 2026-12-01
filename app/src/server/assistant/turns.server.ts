import { randomUUID } from "node:crypto";

import type { Actor } from "@merit/auth";

import {
  AssistantRateLimited,
  AssistantTurnConflict,
  change,
  conversationAccess,
  observeStoppedReviews,
  settleReviewActions,
  view,
  type AssistantRuntimeCatalog,
  type Stored,
  type LockedUpdate,
  type TurnDependencies,
} from "./access.server";
import { seedIds } from "./scope.server";
import {
  conversationState,
  initialState,
  newAction,
  recordReceipt,
  savedEvidence,
  type Action,
  type ConversationState,
} from "./state";
import { advanceTurn, runTurn } from "./worker.server";

export {
  AssistantRateLimited,
  AssistantTurnConflict,
  type AssistantRuntimeCatalog,
} from "./access.server";

type Address = [actor: Actor, workspace: string, id: string];

const pending = (status: Stored["status"]) =>
  status === "running" || status === "awaiting_approval";

const conflict = () => {
  throw new AssistantTurnConflict();
};

/** Approve the named waiting actions, or decline every waiting action in the group. */
const decideGroup = (
  state: ConversationState,
  row: Stored,
  previewId: string,
  actionIds: readonly string[],
  approved: boolean,
) => {
  const group = state.groups.find((item) => item.id === previewId);
  const waiting = group?.actions.filter((item) => item.status === "waiting") ?? [];
  const chosen = new Set(approved ? actionIds : waiting.map((item) => item.id));
  if (
    row.status !== "awaiting_approval" ||
    waiting.length === 0 ||
    chosen.size === 0 ||
    (approved && chosen.size !== actionIds.length) ||
    ![...chosen].every((id) => waiting.some((item) => item.id === id))
  ) {
    return conflict();
  }
  for (const item of waiting) {
    if (approved && chosen.has(item.id)) {
      item.status = "approved";
      continue;
    }
    item.status = "declined";
    state.partialFailure = true;
    recordReceipt(state, item.preview.name, item.preview.input, {
      result: { status: "declined" },
      dependencies: [],
      citations: [],
    });
  }
  const stillPending = state.groups.some((item) =>
    item.actions.some((action) => action.status === "waiting"),
  );
  if (!approved && stillPending) {
    return change(state, "awaiting_approval");
  }
  return change(state, approved || state.deferred.length ? "running" : "completed");
};

const commands = (deps: TurnDependencies, args: Address) => {
  const access = conversationAccess(deps, ...args);

  const update = async (operation: LockedUpdate) => {
    const row = await access.read();
    if (!row) {
      return null;
    }
    const result = await access.locked("latest", (state, tools, prepare, current, scope) => {
      if (current.revision !== row.revision) {
        return conflict();
      }
      return operation(state, tools, prepare, current, scope);
    });
    return result ? view(result) : null;
  };

  const decide = (previewId: string, actionIds: readonly string[], approved: boolean) =>
    update((state, _tools, _prepare, row) =>
      decideGroup(state, row, previewId, actionIds, approved),
    );

  const retry = (previewId: string, actionId: string) =>
    update(async (state, tools, _prepare, row) => {
      const group = state.groups.find((item) => item.id === previewId);
      const action = group?.actions.find((item) => item.id === actionId);
      if (pending(row.status) || !action || action.status !== "failed") {
        return conflict();
      }
      if (action.delivery) {
        await tools.retryDelivery(action.delivery);
        if (row.status === "stopped") {
          // Stop ended assistant work: only resend the email. A fresh attempt lets the stopped
          // conversation record this send's outcome without resuming the action.
          leaveUnconfirmed(action, { id: randomUUID() });
          return change(state, "stopped");
        }
        action.status = "delivering";
        return change(state, "running");
      }
      if (!action.retry) {
        return conflict();
      }
      const { name, input } = action.retry;
      // A failed durable run retains its final outcome. A new approval authorizes a new run.
      const nextInput = name === "run_ai_review" ? { ...input, runId: crypto.randomUUID() } : input;
      const fresh = await tools.preview(name, nextInput, true);
      recordReceipt(state, name, input, fresh);
      if (!fresh.preview) {
        return change(state, row.status);
      }
      // Supersede this retry opportunity so an earlier action cannot be retried twice.
      delete action.retry;
      state.groups.push({ id: randomUUID(), actions: [newAction(fresh.preview)] });
      return change(state, "awaiting_approval");
    });

  return { update, decide, retry };
};

/**
 * Leave a committed delivery stopped and unconfirmed. Its ticket and attempt stay, so the stopped
 * conversation records whether the email was sent once it settles.
 */
const leaveUnconfirmed = (action: Action, attempt: NonNullable<Action["deliveryAttempt"]>) => {
  action.deliveryAttempt = attempt;
  action.result = { ...action.result, delivery: "unconfirmed" };
  action.status = "stopped";
};

const stopActions = (state: ConversationState) => {
  state.deferred = [];
  for (const action of state.groups.flatMap((item) => item.actions)) {
    if (action.status === "delivering" && action.delivery) {
      // The message is committed and still sends.
      leaveUnconfirmed(action, action.deliveryAttempt ?? { id: randomUUID() });
    }
    if (["approved", "waiting", "delivering"].includes(action.status)) {
      action.status = "stopped";
    }
  }
};

const stopOutstandingActions = async (state: ConversationState, tools: AssistantRuntimeCatalog) => {
  delete state.modelAttempt;
  await settleReviewActions(state, tools, true);
  stopActions(state);
  return change(state, "stopped");
};

const stopCurrent: LockedUpdate = (state, tools, prepare, current) =>
  pending(current.status)
    ? stopOutstandingActions(state, tools)
    : observeStoppedReviews(state, tools, prepare, current);

const stopTurn = async (deps: TurnDependencies, args: Address) => {
  const stopped = await conversationAccess(deps, ...args).locked("latest", stopCurrent, "stop");
  return stopped ? view(stopped) : null;
};

export const createAssistantTurns = (deps: TurnDependencies) => {
  const executionAccess = ({ userId }: Actor, workspace: string, id: string) =>
    conversationAccess(deps, { userId, provenance: { interface: "assistant" } }, workspace, id);

  const open = async (...args: Address) => {
    const row = await conversationAccess(deps, ...args).read();
    return row ? view(row) : null;
  };

  return {
    create: async (actor: Actor, workspace: string) =>
      view(await deps.store.create(actor, workspace, change(initialState(), "idle"))),
    list: async (actor: Actor, workspace: string) => {
      const rows = await deps.store.list(actor, workspace);
      const result = [];
      for (const row of rows) {
        const chat = await open(actor, workspace, row.id);
        if (chat) {
          result.push(chat);
        }
      }
      return result;
    },
    open,
    evidence: async (actor: Actor, workspace: string, id: string, key: string) => {
      const row = await conversationAccess(deps, actor, workspace, id).read();
      return row ? savedEvidence(conversationState.parse(row.state), key) : null;
    },
    remove: (...args: Address) => conversationAccess(deps, ...args).remove(stopCurrent),
    run: (...args: Address) => runTurn(executionAccess(...args), deps.model),
    /** One step; `cancellation` is the worker activity's signal, which aborts the model request. */
    advance: (actor: Actor, workspace: string, id: string, cancellation?: AbortSignal) =>
      advanceTurn(executionAccess(actor, workspace, id), deps.model, cancellation),
    start: (
      actor: Actor,
      workspace: string,
      id: string,
      input: { message: string; page?: string },
    ) =>
      commands(deps, [actor, workspace, id]).update(async (state, _tools, _prepare, row, scope) => {
        if (pending(row.status) || !input.message.trim()) {
          return conflict();
        }
        const { admission } = conversationAccess(deps, actor, workspace, id);
        if (!scope || (await admission.busy(scope.tx, scope.userId))) {
          throw new AssistantRateLimited("conversation");
        }
        const refusal = await admission.refusal(scope.tx, scope.organizationId);
        if (refusal === "hourly" || refusal === "daily") {
          throw new AssistantRateLimited("budget");
        }
        state.steps = 0;
        state.bodyReads = 0;
        state.partialFailure = false;
        state.deferred = [];
        delete state.error;
        delete state.modelAttempt;
        for (const id of seedIds(input.message, input.page)) {
          if (!state.scope.includes(id)) {
            state.scope.push(id);
          }
        }
        state.messages.push({ role: "user", text: input.message, page: input.page });
        return change(state, "running");
      }),
    approve: (
      actor: Actor,
      workspace: string,
      id: string,
      { previewId, actionIds }: { previewId: string; actionIds: readonly string[] },
    ) => commands(deps, [actor, workspace, id]).decide(previewId, actionIds, true),
    decline: (actor: Actor, workspace: string, id: string, { previewId }: { previewId: string }) =>
      commands(deps, [actor, workspace, id]).decide(previewId, [], false),
    retry: (
      actor: Actor,
      workspace: string,
      id: string,
      { previewId, actionId }: { previewId: string; actionId: string },
    ) => commands(deps, [actor, workspace, id]).retry(previewId, actionId),
    stop: (...args: Address) => stopTurn(deps, args),
  };
};
