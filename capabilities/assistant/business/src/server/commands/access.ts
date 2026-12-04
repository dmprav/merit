import type { Actor } from "@merit/auth";
import type { Database, Transaction } from "@merit/db";
import type { ProviderAttempt } from "@merit/organizations/domain/provider-attempt";
import {
  admitProviderCall,
  assistantConversationBusy,
  finishProviderCall,
  providerAdmissionRefusal,
} from "@merit/organizations/provider-admission";

import type { AssistantModel } from "../../api/model";
import type { readObservation } from "../../domain/observation";
import { publicState, recordReceipt, turnCount, type ConversationState } from "../../domain/state";
import type { AssistantCatalog, AssistantExecution, DeliveryTicket } from "../../domain/tools";
import type { CheckpointIntent } from "../persistence/assistant-conversations";
import type { CheckpointView } from "../persistence/checkpoint";
import type { createAssistantStore } from "../persistence/commands/store";
import { readWorkerObservation } from "../persistence/observations";

export type AssistantRuntimeCatalog = AssistantCatalog & {
  readObservation?: (input: Record<string, unknown>) => Promise<ReturnType<typeof readObservation>>;
  /**
   * Put the failed message of a saved ticket back to `pending`, in the retry's own transaction,
   * so its workflow sends it again. Nothing else makes a failed message deliverable.
   */
  retryDelivery: (ticket: DeliveryTicket) => Promise<void>;
  /** Where the saved message stands now. `pending` means a later step asks again. */
  deliver: (ticket: DeliveryTicket) => Promise<"sent" | "failed" | "unavailable" | "pending">;
};

class RejectedWrite extends Error {
  readonly receipt: AssistantExecution;
  constructor(receipt: AssistantExecution) {
    super("The business operation rejected this change.");
    this.receipt = receipt;
  }
}

const transactionalCatalog = (
  db: Transaction,
  create: (db: Database) => AssistantRuntimeCatalog,
): AssistantRuntimeCatalog => ({
  ...create(db),
  execute: async (preview) => {
    try {
      return await db.transaction(async (savepoint) => {
        const receipt = await create(savepoint).execute(preview);
        if (
          receipt.kind === "completed" ||
          receipt.kind === "reviewing" ||
          receipt.kind === "delivering"
        ) {
          return receipt;
        }
        throw new RejectedWrite(receipt);
      });
    } catch (error) {
      if (error instanceof RejectedWrite) {
        return error.receipt;
      }
      throw error;
    }
  },
});

type Store = ReturnType<typeof createAssistantStore>;

export type Stored = NonNullable<Awaited<ReturnType<Store["read"]>>>;

export type TurnDependencies = {
  store: Pick<
    Store,
    | "hasCurrentModelAttempt"
    | "getConsent"
    | "create"
    | "list"
    | "resume"
    | "evidence"
    | "read"
    | "save"
    | "runLocked"
    | "inWorkspace"
    | "remove"
  >;
  /** Capture workflow notifications until after the conversation transaction commits. */
  catalog: (
    actor: Actor,
    workspace: string,
    tx?: Database,
    afterCommit?: (notify: () => Promise<unknown>) => void,
  ) => AssistantRuntimeCatalog;
  model: AssistantModel;
  prepareAttempt?: (
    tx: Transaction,
    organizationId: string,
    attemptId: string,
    conversationId: string,
    turnNumber: number,
  ) => Promise<ProviderAttempt>;
  /** Real admissions when omitted. Tests supply a port that does not touch a database. */
  admission?: {
    busy: typeof assistantConversationBusy;
    refusal: typeof providerAdmissionRefusal;
    admit: typeof admitProviderCall;
    finish: typeof finishProviderCall;
  };
};

export class AssistantTurnConflict extends Error {
  constructor() {
    super("The conversation has changed. Reopen it to see the current work.");
  }
}

export const turnPending = (status: Stored["status"]) =>
  status === "running" || status === "awaiting_approval";

export const view = ({ state, ...row }: Stored) => ({
  ...row,
  ...publicState(state, !turnPending(row.status)),
});

export const change = (state: ConversationState, status: Stored["status"]) => ({ state, status });

/** Record each accepted review under its owner's permissions, including a save that won the stop race. */
export const settleReviewActions = async (
  state: ConversationState,
  tools: AssistantRuntimeCatalog,
  cancel: boolean,
) => {
  for (const action of state.groups.flatMap((group) => group.actions)) {
    if (action.status !== "reviewing") {
      continue;
    }
    const outcome = await tools.reviewOutcome(action.preview, cancel);
    if (!outcome || outcome.kind === "pending") {
      throw new Error("Could not settle the stopped review.");
    }
    if (outcome.kind === "completed") {
      recordReceipt(state, action.preview.name, action.preview.input, outcome, action.id);
      action.result = outcome.result;
      action.status = "succeeded";
    } else {
      action.status = "stopped";
    }
  }
};

const hasReviewingAction = (state: ConversationState) =>
  state.groups.some((group) => group.actions.some((action) => action.status === "reviewing"));

export type AdmissionScope = {
  tx: Transaction;
  organizationId: string;
  userId: string;
};

/** A turn was refused before a provider call: the workspace budget, or a conversation already running. */
export class AssistantRateLimited extends Error {
  readonly reason: "budget" | "conversation";
  constructor(reason: "budget" | "conversation") {
    super(
      reason === "budget"
        ? "This workspace has reached its Merit AI limit."
        : "A conversation is already running.",
    );
    this.reason = reason;
  }
}

export type LockedUpdate = (
  state: ConversationState,
  tools: AssistantRuntimeCatalog,
  prepareAttempt: (attemptId: string) => Promise<ProviderAttempt | undefined>,
  current: Stored,
  scope?: AdmissionScope,
) => Promise<ReturnType<typeof change> | null> | ReturnType<typeof change> | null;

export const observeStoppedReviews: LockedUpdate = async (state, tools, _prepare, current) => {
  if (current.status !== "stopped" || !hasReviewingAction(state)) {
    return null;
  }
  await settleReviewActions(state, tools, false);
  return change(state, "stopped");
};

const preparedAttempt =
  (
    deps: TurnDependencies,
    db: Transaction,
    organizationId: string,
    conversationId: string,
    turns: number,
  ) =>
  async (attemptId: string) =>
    deps.prepareAttempt?.(db, organizationId, attemptId, conversationId, turns);

const workspaceAdmission = {
  busy: assistantConversationBusy,
  refusal: providerAdmissionRefusal,
  admit: admitProviderCall,
  finish: finishProviderCall,
};

/** The provider admission port, and the way to finish a held admission whatever became of the chat. */
const admissionAccess = (deps: TurnDependencies, actor: Actor, workspace: string) => {
  const admission = deps.admission ?? workspaceAdmission;
  return {
    admission,
    finishAdmission: (admissionId: string | undefined) =>
      admissionId
        ? deps.store.inWorkspace(actor, workspace, (tx) => admission.finish(tx, admissionId))
        : undefined,
  };
};

export const conversationAccess = (
  deps: TurnDependencies,
  actor: Actor,
  workspace: string,
  id: string,
  projection: CheckpointView = "public",
) => {
  const { store } = deps;

  const catalog = (db?: Database, afterCommit?: (notify: () => Promise<unknown>) => void) =>
    deps.catalog(actor, workspace, db, afterCommit);

  const readAuthorized = async () => {
    const row = await store.read(actor, workspace, id, projection);
    if (!row || row.status === "unavailable") {
      return null;
    }
    const state = row.state;
    if (await catalog().permits(state.dependencies)) {
      return row;
    }
    await store.save(actor, workspace, id, row.revision, change(state, "unavailable"), projection);
    return null;
  };

  const commit = async <T>(
    update: LockedUpdate,
    write: (operation: Parameters<Store["runLocked"]>[4]) => Promise<T>,
  ) => {
    const notifications: Array<() => Promise<unknown>> = [];
    const result = await write(async (db, current, organizationId) => {
      const state = current.state;
      const tools = transactionalCatalog(db, (tx) =>
        catalog(tx, (notify) => notifications.push(notify)),
      );
      const window = state.historyWindow;
      if (window) {
        tools.readObservation = (input) =>
          readWorkerObservation(db, id, state.messages, window, input);
      }
      if (current.status === "unavailable" || !(await tools.permits(state.dependencies))) {
        return change(state, "unavailable");
      }
      return update(
        state,
        tools,
        preparedAttempt(deps, db, organizationId, id, turnCount(state)),
        current,
        { tx: db, organizationId, userId: actor.userId },
      );
    });
    if (result) {
      await Promise.all(notifications.map((notify) => notify()));
    }
    return result;
  };

  const locked = async (row: Stored | "latest", intent: CheckpointIntent, update: LockedUpdate) => {
    const revision = row === "latest" ? row : row.revision;
    const result = await commit(update, (operation) =>
      store.runLocked(actor, workspace, id, revision, operation, intent, projection),
    );
    return result?.status === "unavailable" ? null : result;
  };

  const remove = (stop: LockedUpdate) =>
    commit(stop, (operation) => store.remove(actor, workspace, id, operation));

  const read = async () => {
    const row = await readAuthorized();
    if (row?.status !== "stopped" || !hasReviewingAction(row.state)) {
      return row;
    }
    return locked("latest", "stop", observeStoppedReviews);
  };

  return {
    read,
    locked,
    remove,
    catalog,
    ...admissionAccess(deps, actor, workspace),
    hasCurrentModelAttempt: (attemptId: string) =>
      store.hasCurrentModelAttempt(actor, workspace, id, attemptId),
    consent: () => store.getConsent(actor, workspace),
  };
};

export type Access = ReturnType<typeof conversationAccess>;
