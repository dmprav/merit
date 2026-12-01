import { randomUUID } from "node:crypto";

import type { Actor } from "@merit/auth";

import {
  AssistantTurnConflict,
  change,
  conversationAccess,
  settleReviewActions,
  view,
  type AssistantRuntimeCatalog,
  type Stored,
  type TurnDependencies,
} from "./access.server";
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

export { AssistantTurnConflict, type AssistantRuntimeCatalog } from "./access.server";

type Address = [actor: Actor, workspace: string, id: string];

const pending = (status: Stored["status"]) =>
  status === "running" || status === "awaiting_approval";

const conflict = () => {
  throw new AssistantTurnConflict();
};

const commands = (deps: TurnDependencies, args: Address) => {
  const access = conversationAccess(deps, ...args);

  const update = async (operation: (row: Stored) => Parameters<typeof access.locked>[1]) => {
    const row = await access.read();
    if (!row) {
      return null;
    }
    const result = await access.locked(row, operation(row));
    return result ? view(result) : null;
  };

  const decide = (previewId: string, approved: boolean) =>
    update((row) => (state) => {
      const group = state.groups.find((item) => item.id === previewId);
      if (
        row.status !== "awaiting_approval" ||
        !group?.actions.some((item) => item.status === "waiting")
      ) {
        return conflict();
      }
      for (const item of group.actions) {
        if (item.status === "waiting") {
          item.status = approved ? "approved" : "declined";
          if (!approved) {
            state.partialFailure = true;
            recordReceipt(state, item.preview.name, item.preview.input, {
              result: { status: "declined" },
              dependencies: [],
              citations: [],
            });
          }
        }
      }
      const stillPending = state.groups.some((item) =>
        item.actions.some((action) => action.status === "waiting"),
      );
      if (!approved && stillPending) {
        return change(state, "awaiting_approval");
      }
      return change(state, approved || state.deferred.length ? "running" : "completed");
    });

  const retry = (previewId: string, actionId: string) =>
    update((row) => async (state, tools) => {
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

const stopTurn = async (deps: TurnDependencies, args: Address) => {
  const access = conversationAccess(deps, ...args);
  // A competing worker can finish one step while Stop obtains the chat lock.
  for (;;) {
    const row = await access.read();
    if (!row || !pending(row.status)) {
      return row ? view(row) : null;
    }
    const stopped = await access.locked(row, stopOutstandingActions, "stop");
    if (stopped) {
      return view(stopped);
    }
  }
};

export const createAssistantTurns = (deps: TurnDependencies) => {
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
    // The model request runs in the worker. Delete cannot abort it from here: the host signals
    // the conversation's workflow, which cancels the step.
    remove: async (...args: Address) => {
      // A new turn can start between Stop and Delete. In that case stop the new work too.
      for (;;) {
        const stopped = await stopTurn(deps, args);
        const row = stopped ?? (await deps.store.read(...args));
        if (!row) {
          return false;
        }
        if (await deps.store.remove(...args, row.revision)) {
          return true;
        }
        if ((await deps.store.read(...args))?.revision === row.revision) {
          return false;
        }
      }
    },
    run: (...args: Address) => runTurn(conversationAccess(deps, ...args), deps.model),
    /** One step; `cancellation` is the worker activity's signal, which aborts the model request. */
    advance: (actor: Actor, workspace: string, id: string, cancellation?: AbortSignal) =>
      advanceTurn(conversationAccess(deps, actor, workspace, id), deps.model, cancellation),
    start: (
      actor: Actor,
      workspace: string,
      id: string,
      input: { message: string; page?: string },
    ) =>
      commands(deps, [actor, workspace, id]).update((row) => (state) => {
        if (pending(row.status) || !input.message.trim()) {
          return conflict();
        }
        state.steps = 0;
        state.partialFailure = false;
        state.deferred = [];
        delete state.error;
        delete state.modelAttempt;
        state.messages.push({ role: "user", text: input.message, page: input.page });
        return change(state, "running");
      }),
    approve: (actor: Actor, workspace: string, id: string, { previewId }: { previewId: string }) =>
      commands(deps, [actor, workspace, id]).decide(previewId, true),
    decline: (actor: Actor, workspace: string, id: string, { previewId }: { previewId: string }) =>
      commands(deps, [actor, workspace, id]).decide(previewId, false),
    retry: (
      actor: Actor,
      workspace: string,
      id: string,
      { previewId, actionId }: { previewId: string; actionId: string },
    ) => commands(deps, [actor, workspace, id]).retry(previewId, actionId),
    stop: (...args: Address) => stopTurn(deps, args),
  };
};
