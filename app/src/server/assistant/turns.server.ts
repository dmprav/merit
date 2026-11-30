import { randomUUID } from "node:crypto";

import type { Actor } from "@merit/auth";
import {
  admitProviderCall,
  assistantConversationBusy,
  finishProviderCall,
  providerAdmissionRefusal,
} from "@merit/organizations/provider-admission";

import {
  AssistantRateLimited,
  AssistantTurnConflict,
  change,
  conversationAccess,
  view,
  type AssistantLock,
  type ProviderAdmissionPort,
  type Stored,
  type TurnDependencies,
} from "./access.server";
import {
  conversationState,
  initialState,
  newAction,
  recordReceipt,
  savedEvidence,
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

/** A conversation that is not already running may become running only when this person has none. */
const enterRunning = async (
  admission: ProviderAdmissionPort,
  scope: AssistantLock,
  from: Stored["status"],
  next: ReturnType<typeof change>,
) => {
  if (
    next.status === "running" &&
    from !== "running" &&
    (await admission.busy(scope.tx, scope.userId))
  ) {
    throw new AssistantRateLimited("conversation");
  }
  return next;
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
    update((row) => async (state, _tools, scope) => {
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
      return enterRunning(
        access.admission,
        scope,
        row.status,
        change(state, approved || state.deferred.length ? "running" : "completed"),
      );
    });

  const retry = (previewId: string, actionId: string) =>
    update((row) => async (state, tools, scope) => {
      const group = state.groups.find((item) => item.id === previewId);
      const action = group?.actions.find((item) => item.id === actionId);
      if (pending(row.status) || !action || action.status !== "failed") {
        return conflict();
      }
      if (action.delivery) {
        await tools.retryDelivery(action.delivery);
        action.status = "delivering";
        return enterRunning(access.admission, scope, row.status, change(state, "running"));
      }
      if (!action.retry) {
        return conflict();
      }
      const { name, input } = action.retry;
      const fresh = await tools.preview(name, input, true);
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

const stopActions = (state: ConversationState) => {
  state.deferred = [];
  for (const action of state.groups.flatMap((item) => item.actions)) {
    if (action.status === "delivering" && action.delivery) {
      // The message is committed and still sends. Keep its ticket and an attempt, so the
      // conversation records the outcome once it settles even though it is stopped.
      action.deliveryAttempt ??= { id: randomUUID() };
      action.result = { ...action.result, delivery: "unconfirmed" };
    }
    if (["approved", "waiting", "delivering"].includes(action.status)) {
      action.status = "stopped";
    }
  }
};

const stopTurn = async (deps: TurnDependencies, args: Address) => {
  const access = conversationAccess(deps, ...args);
  // A competing worker can finish one step while Stop obtains the chat lock.
  for (;;) {
    const row = await access.read();
    if (!row || !pending(row.status)) {
      return row ? view(row) : null;
    }
    const state = conversationState.parse(row.state);
    delete state.modelAttempt;
    stopActions(state);
    const stopped = await deps.store.save(...args, row.revision, change(state, "stopped"));
    if (stopped) {
      const current = await access.read();
      return current ? view(current) : null;
    }
  }
};

export const createAssistantTurns = (input: TurnDependencies) => {
  const deps: TurnDependencies = {
    ...input,
    admission: input.admission ?? {
      admit: admitProviderCall,
      finish: finishProviderCall,
      refusal: providerAdmissionRefusal,
      busy: assistantConversationBusy,
    },
  };

  const open = async (...args: Address) => {
    const row = await conversationAccess(deps, ...args).read();
    return row ? view(row) : null;
  };

  return {
    create: async (actor: Actor, workspace: string) =>
      view(await deps.store.create(actor, workspace, change(initialState(), "idle"))),
    list: (actor: Actor, workspace: string) => deps.store.listSummaries(actor, workspace),
    open,
    evidence: async (actor: Actor, workspace: string, id: string, key: string) => {
      const row = await conversationAccess(deps, actor, workspace, id).read();
      return row ? savedEvidence(conversationState.parse(row.state), key) : null;
    },
    // The model request runs in the worker. Delete cannot abort it from here: the host signals
    // the conversation's workflow, which cancels the step.
    remove: (...args: Address) => deps.store.remove(...args),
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
      commands(deps, [actor, workspace, id]).update((row) => async (state, _tools, scope) => {
        if (pending(row.status) || !input.message.trim()) {
          return conflict();
        }
        const { admission } = conversationAccess(deps, actor, workspace, id);
        if (await admission.busy(scope.tx, scope.userId)) {
          throw new AssistantRateLimited("conversation");
        }
        const refusal = await admission.refusal(scope.tx, scope.organizationId);
        if (refusal === "hourly" || refusal === "daily") {
          throw new AssistantRateLimited("budget");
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
