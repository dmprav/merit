import type { Actor } from "@merit/identity";

import { seedIds } from "../../domain/scope";
import {
  clearFailure,
  initialState,
  leaveUnconfirmed,
  stopActions,
  newAction,
  recordReceipt,
  type ConversationState,
} from "../../domain/state";
import type { LockedTurnOperation } from "../../domain/turn-execution";
import {
  AssistantRateLimited,
  AssistantTurnConflict,
  change,
  conversationAccess,
  observeStoppedReviews,
  settleReviewActions,
  turnPending,
  view,
  type AssistantRuntimeCatalog,
  type Stored,
  type TurnDependencies,
} from "./access";
import { advanceTurn, runTurn } from "./worker";

export {
  AssistantRateLimited,
  AssistantTurnConflict,
  type AssistantRuntimeCatalog,
} from "./access";

type Address = [actor: Actor, workspace: string, id: string];

const conflict = () => {
  throw new AssistantTurnConflict();
};

type GroupDecision =
  | { decision: "approve"; actionIds: readonly string[] }
  | { decision: "decline"; actionIds?: never };

/** Approve the named waiting actions, or decline every waiting action in the group. */
const decideGroup = (row: Stored, previewId: string, decision: GroupDecision) => {
  const { state } = row;
  const group = state.groups.find((item) => item.id === previewId);
  const waiting = group?.actions.filter((item) => item.status === "waiting") ?? [];
  if (row.status !== "awaiting_approval" || waiting.length === 0) {
    return conflict();
  }
  const chosen = new Set(decision.actionIds);
  if (
    decision.decision === "approve" &&
    (chosen.size === 0 ||
      chosen.size !== decision.actionIds.length ||
      ![...chosen].every((id) => waiting.some((item) => item.id === id)))
  ) {
    return conflict();
  }
  state.lastInteractionAt = new Date().toISOString();
  for (const item of waiting) {
    if (chosen.has(item.id)) {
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
  if (decision.decision === "decline" && stillPending) {
    return change(state, "awaiting_approval");
  }
  if (decision.decision === "approve" || state.deferred.length) {
    return change(state, "running");
  }
  return change(state, waiting.some((item) => item.returnToStopped) ? "stopped" : "completed");
};

type TurnInput = { message: string; page?: string };

const beginTurn =
  (input: TurnInput): LockedTurnOperation =>
  async ({ state, status }, { admission }) => {
    if (turnPending(status) || !input.message.trim()) {
      return conflict();
    }
    if (await admission.busy()) {
      throw new AssistantRateLimited("conversation");
    }
    const refusal = await admission.refusal();
    if (refusal?.reason === "hourly" || refusal?.reason === "daily") {
      throw new AssistantRateLimited("budget", refusal.retryAt);
    }
    state.lastInteractionAt = new Date().toISOString();
    state.steps = 0;
    state.bodyReads = 0;
    state.partialFailure = false;
    state.deferred = [];
    clearFailure(state);
    delete state.modelAttempt;
    for (const id of seedIds(input.message, input.page)) {
      if (!state.scope.includes(id)) {
        state.scope.push(id);
      }
    }
    state.messages.push({ role: "user", text: input.message, page: input.page });
    return change(state, "running");
  };

const commands = (deps: TurnDependencies, args: Address) => {
  const access = conversationAccess(deps, ...args);

  const update = async (intent: "conversation" | "workspace", operation: LockedTurnOperation) => {
    const row = await access.read();
    if (!row) {
      return null;
    }
    const result = await access.locked("latest", intent, (current, turn) => {
      if (current.revision !== row.revision) {
        return conflict();
      }
      return operation(current, turn);
    });
    return result ? view(result) : null;
  };

  const decide = (previewId: string, decision: GroupDecision) =>
    update("conversation", (row) => decideGroup(row, previewId, decision));

  const retry = (previewId: string, actionId: string) =>
    update("workspace", async ({ state, status }, { catalog }) => {
      const group = state.groups.find((item) => item.id === previewId);
      const action = group?.actions.find((item) => item.id === actionId);
      if (turnPending(status) || !action || action.status !== "failed") {
        return conflict();
      }
      if (action.delivery) {
        if (!(await catalog.retryDelivery(action.delivery))) {
          return conflict();
        }
        if (status === "completed" || status === "stopped" || action.resendOnly) {
          // Record the send's outcome independently of any later turn.
          leaveUnconfirmed(action, { id: crypto.randomUUID() });
          return change(state, status);
        }
        // A separate delivery retry uses the current turn's disposition.
        delete action.returnToStopped;
        action.status = "delivering";
        clearFailure(state);
        return change(state, "running");
      }
      if (!action.retry) {
        return conflict();
      }
      const { name, input } = action.retry;
      const fresh = await catalog.preview(name, input, "retry");
      recordReceipt(state, name, input, fresh);
      if (!fresh.preview) {
        return change(state, status);
      }
      // Supersede this retry opportunity so an earlier action cannot be retried twice.
      delete action.retry;
      const replacement = newAction(fresh.preview);
      if (status === "stopped") {
        replacement.returnToStopped = true;
      }
      state.groups.push({ id: crypto.randomUUID(), actions: [replacement] });
      clearFailure(state);
      return change(state, "awaiting_approval");
    });

  const start = (input: TurnInput) => update("conversation", beginTurn(input));

  return { start, decide, retry };
};

const stopOutstandingActions = async (state: ConversationState, tools: AssistantRuntimeCatalog) => {
  await settleReviewActions(state, (preview) => tools.cancelReviewOutcome(preview));
  stopActions(state);
  return change(state, "stopped");
};

const stopCurrent: LockedTurnOperation = (current, turn) =>
  turnPending(current.status)
    ? stopOutstandingActions(current.state, turn.catalog)
    : observeStoppedReviews(current, turn);

const stopTurn = async (deps: TurnDependencies, args: Address) => {
  const stopped = await conversationAccess(deps, ...args).locked("latest", "stop", stopCurrent);
  return stopped ? view(stopped) : null;
};

const executionAccess = (
  deps: TurnDependencies,
  { userId }: Actor,
  workspace: string,
  id: string,
) =>
  conversationAccess(
    deps,
    { userId, provenance: { interface: "assistant" } },
    workspace,
    id,
    "worker",
  );

export const createAssistantTurns = (deps: TurnDependencies) => {
  const open = async (...args: Address) => {
    const row = await conversationAccess(deps, ...args).read();
    return row ? view(row) : null;
  };

  return {
    create: async (actor: Actor, workspace: string) =>
      view(await deps.store.create(actor, workspace, change(initialState(), "idle"))),
    list: deps.store.list,
    resume: deps.store.resume,
    open,
    evidence: async (actor: Actor, workspace: string, id: string, key: string) => {
      const result = await deps.store.evidence(actor, workspace, id, key);
      if (result.status === "ready") {
        return result.evidence;
      }
      const settled = await conversationAccess(deps, actor, workspace, id, "worker").locked(
        "latest",
        "stop",
        observeStoppedReviews,
      );
      if (!settled) {
        return null;
      }
      const refreshed = await deps.store.evidence(actor, workspace, id, key);
      return refreshed.status === "ready" ? refreshed.evidence : null;
    },
    remove: (...args: Address) => conversationAccess(deps, ...args).remove(stopCurrent),
    run: (...args: Address) => runTurn(executionAccess(deps, ...args), deps.model),
    /** One step; `cancellation` is the worker activity's signal, which aborts the model request. */
    advance: (actor: Actor, workspace: string, id: string, cancellation?: AbortSignal) =>
      advanceTurn(executionAccess(deps, actor, workspace, id), deps.model, cancellation),
    start: (actor: Actor, workspace: string, id: string, input: TurnInput) =>
      commands(deps, [actor, workspace, id]).start(input),
    approve: (
      actor: Actor,
      workspace: string,
      id: string,
      { previewId, actionIds }: { previewId: string; actionIds: readonly string[] },
    ) =>
      commands(deps, [actor, workspace, id]).decide(previewId, { decision: "approve", actionIds }),
    decline: (actor: Actor, workspace: string, id: string, { previewId }: { previewId: string }) =>
      commands(deps, [actor, workspace, id]).decide(previewId, { decision: "decline" }),
    retry: (
      actor: Actor,
      workspace: string,
      id: string,
      { previewId, actionId }: { previewId: string; actionId: string },
    ) => commands(deps, [actor, workspace, id]).retry(previewId, actionId),
    stop: (...args: Address) => stopTurn(deps, args),
  };
};
