import type { Actor } from "@merit/auth";
import type { Database, Transaction } from "@merit/db";
import type { AssistantCatalog, AssistantPreview, AssistantReceipt } from "@merit/mcp/assistant";
import type {
  admitProviderCall,
  assistantConversationBusy,
  finishProviderCall,
  providerAdmissionRefusal,
} from "@merit/organizations/provider-admission";
import type { createAssistantStore } from "@merit/organizations/server/assistant";

import { endModelRequest } from "./model-request.server";
import type { AssistantModel } from "./openai.server";
import {
  conversationState,
  publicState,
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

export type ProviderAdmissionPort = {
  admit: typeof admitProviderCall;
  finish: typeof finishProviderCall;
  refusal: typeof providerAdmissionRefusal;
  /** True when this person already has a running conversation. Holds the user lock until commit. */
  busy: typeof assistantConversationBusy;
};

export type AssistantLock = {
  tx: Transaction;
  organizationId: string;
  userId: string;
};

export type TurnDependencies = {
  store: Pick<
    Store,
    | "getConsent"
    | "create"
    | "list"
    | "listSummaries"
    | "read"
    | "head"
    | "save"
    | "runLocked"
    | "remove"
    | "finishAdmission"
  >;
  /** Real admissions when omitted. Tests supply a port that does not touch a database. */
  admission?: ProviderAdmissionPort;
  /**
   * `signal` aborts the model request of a slow tool that runs outside any transaction; it
   * has no effect on a catalog made for a transaction.
   */
  catalog: (
    actor: Actor,
    workspace: string,
    tx?: Database,
    signal?: AbortSignal,
  ) => AssistantRuntimeCatalog;
  model: AssistantModel;
};

export class AssistantTurnConflict extends Error {
  constructor() {
    super("The conversation has changed. Reopen it to see the current work.");
  }
}

/** Starting a turn was refused before the conversation was marked running. */
export class AssistantRateLimited extends Error {
  readonly reason: "conversation" | "budget";

  constructor(reason: "conversation" | "budget") {
    super(
      reason === "budget"
        ? "This workspace has reached its Merit AI limit. Ask again later."
        : "A conversation is already running.",
    );
    this.reason = reason;
  }
}

export const view = ({ state, ...row }: Stored) => ({
  ...row,
  ...publicState(conversationState.parse(state)),
});

export const change = (state: ConversationState, status: Stored["status"]) => ({ state, status });

export const conversationAccess = (
  deps: TurnDependencies,
  actor: Actor,
  workspace: string,
  id: string,
) => {
  const { store } = deps;
  const admission = deps.admission;
  if (!admission) {
    throw new Error("Assistant turns need a provider admission port.");
  }

  const catalog = (db?: Database, signal?: AbortSignal) =>
    deps.catalog(actor, workspace, db, signal);

  const read = async () => {
    const row = await store.read(actor, workspace, id);
    if (!row || row.status === "unavailable") {
      return null;
    }
    const state = conversationState.parse(row.state);
    if (await catalog().permits(state.dependencies)) {
      return row;
    }
    if (await store.save(actor, workspace, id, row.revision, change(state, "unavailable"))) {
      endModelRequest(row.id);
    }
    return null;
  };

  const locked = async (
    row: Stored,
    update: (
      state: ConversationState,
      tools: AssistantRuntimeCatalog,
      scope: AssistantLock,
    ) => Promise<ReturnType<typeof change> | null> | ReturnType<typeof change> | null,
  ) => {
    const result = await store.runLocked(
      actor,
      workspace,
      id,
      row.revision,
      async (db, current) => {
        const state = conversationState.parse(current.state);
        const tools = transactionalCatalog(db, catalog);
        if (current.status === "unavailable" || !(await tools.permits(state.dependencies))) {
          return change(state, "unavailable");
        }
        return update(state, tools, {
          tx: db,
          organizationId: current.organizationId,
          userId: actor.userId,
        });
      },
    );
    return result?.status === "unavailable" ? null : result;
  };

  return {
    read,
    locked,
    catalog,
    consent: () => store.getConsent(actor, workspace),
    admission,
    finishAdmission: (admissionId: string) => store.finishAdmission(actor, workspace, admissionId),
  };
};

export type Access = ReturnType<typeof conversationAccess>;
