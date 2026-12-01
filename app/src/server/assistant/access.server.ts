import type { Actor } from "@merit/auth";
import type { Database, Transaction } from "@merit/db";
import type { AssistantCatalog, AssistantPreview, AssistantReceipt } from "@merit/mcp/assistant";
import type { ProviderAttempt } from "@merit/organizations/domain/provider-attempt";
import {
  admitProviderCall,
  assistantConversationBusy,
  finishProviderCall,
  providerAdmissionRefusal,
} from "@merit/organizations/provider-admission";
import type { createAssistantStore } from "@merit/organizations/server/assistant";

import type { AssistantModel } from "./openai.server";
import {
  conversationState,
  publicState,
  recordReceipt,
  type ConversationState,
  type DeliveryTicket,
} from "./state";

export type AssistantRuntimeCatalog = Omit<AssistantCatalog, "execute"> & {
  execute: (
    preview: AssistantPreview,
  ) => Promise<AssistantReceipt & { retry?: AssistantPreview; delivery?: DeliveryTicket }>;
  /**
   * Put the failed message of a saved ticket back to `pending`, in the retry's own transaction,
   * so its workflow sends it again. Nothing else makes a failed message deliverable.
   */
  retryDelivery: (ticket: DeliveryTicket) => Promise<void>;
  /** Where the saved message stands now. `pending` means a later step asks again. */
  deliver: (ticket: DeliveryTicket) => Promise<"sent" | "failed" | "unavailable" | "pending">;
};

class RejectedWrite extends Error {
  readonly receipt: Awaited<ReturnType<AssistantRuntimeCatalog["execute"]>>;
  constructor(receipt: Awaited<ReturnType<AssistantRuntimeCatalog["execute"]>>) {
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
        if (receipt.result.status !== "ok") {
          throw new RejectedWrite(receipt);
        }
        return receipt;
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
    | "read"
    | "save"
    | "runLocked"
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

export const view = ({ state, ...row }: Stored) => ({
  ...row,
  ...publicState(conversationState.parse(state)),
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
    if (!outcome || outcome.result.status === "pending") {
      throw new Error("Could not settle the stopped review.");
    }
    if (outcome.result.status === "ok") {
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

export const conversationAccess = (
  deps: TurnDependencies,
  actor: Actor,
  workspace: string,
  id: string,
) => {
  const { store } = deps;

  const catalog = (db?: Database, afterCommit?: (notify: () => Promise<unknown>) => void) =>
    deps.catalog(actor, workspace, db, afterCommit);

  const readAuthorized = async () => {
    const row = await store.read(actor, workspace, id);
    if (!row || row.status === "unavailable") {
      return null;
    }
    const state = conversationState.parse(row.state);
    if (await catalog().permits(state.dependencies)) {
      return row;
    }
    await store.save(actor, workspace, id, row.revision, change(state, "unavailable"));
    return null;
  };

  const commit = async <T>(
    update: LockedUpdate,
    write: (operation: Parameters<Store["runLocked"]>[4]) => Promise<T>,
  ) => {
    const notifications: Array<() => Promise<unknown>> = [];
    const result = await write(async (db, current, organizationId) => {
      const state = conversationState.parse(current.state);
      const tools = transactionalCatalog(db, (tx) =>
        catalog(tx, (notify) => notifications.push(notify)),
      );
      if (current.status === "unavailable" || !(await tools.permits(state.dependencies))) {
        return change(state, "unavailable");
      }
      return update(
        state,
        tools,
        preparedAttempt(
          deps,
          db,
          organizationId,
          id,
          state.messages.filter((message) => message.role === "user").length,
        ),
        current,
        { tx: db, organizationId, userId: actor.userId },
      );
    });
    if (result) {
      await Promise.all(notifications.map((notify) => notify()));
    }
    return result;
  };

  const locked = async (row: Stored | "latest", update: LockedUpdate, intent?: "stop") => {
    const revision = row === "latest" ? row : row.revision;
    const result = await commit(update, (operation) =>
      store.runLocked(actor, workspace, id, revision, operation, intent),
    );
    return result?.status === "unavailable" ? null : result;
  };

  const remove = (stop: LockedUpdate) =>
    commit(stop, (operation) => store.remove(actor, workspace, id, operation));

  const read = async () => {
    const row = await readAuthorized();
    if (row?.status !== "stopped" || !hasReviewingAction(conversationState.parse(row.state))) {
      return row;
    }
    return locked("latest", observeStoppedReviews, "stop");
  };

  return {
    read,
    locked,
    remove,
    catalog,
    admission: deps.admission ?? workspaceAdmission,
    hasCurrentModelAttempt: (attemptId: string) =>
      store.hasCurrentModelAttempt(actor, workspace, id, attemptId),
    consent: () => store.getConsent(actor, workspace),
  };
};

export type Access = ReturnType<typeof conversationAccess>;
