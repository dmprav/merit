import type { Database, Transaction } from "@merit/db";
import type { Actor } from "@merit/identity";
import type { ProviderAttempt } from "@merit/organizations/domain/provider-attempt";
import {
  admitProviderCall,
  assistantConversationBusy,
  finishProviderCall,
  providerAdmissionRefusal,
} from "@merit/organizations/provider-admission";

import type { CheckpointIntent, CheckpointView } from "../../../domain/checkpoint";
import { turnCount } from "../../../domain/state";
import type { AssistantExecution } from "../../../domain/tools";
import type { AssistantRuntimeCatalog, LockedTurnOperation } from "../../../domain/turn-execution";
import type { CheckpointOperation } from "../assistant-conversations";
import { readWorkerObservation } from "../observations";
import type { createAssistantStore } from "./store";

class RejectedWrite extends Error {
  readonly receipt: AssistantExecution;
  constructor(receipt: AssistantExecution) {
    super("The business operation rejected this change.");
    this.receipt = receipt;
  }
}

const transactionalCatalog = (
  tx: Transaction,
  create: (db: Database) => AssistantRuntimeCatalog,
): AssistantRuntimeCatalog => ({
  ...create(tx),
  execute: async (preview) => {
    try {
      return await tx.transaction(async (savepoint) => {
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

type Dependencies = {
  store: ReturnType<typeof createAssistantStore>;
  /** Capture workflow notifications until after the conversation transaction commits. */
  catalog: (
    actor: Actor,
    workspace: string,
    tx: Database,
    afterCommit: (notify: () => Promise<unknown>) => void,
  ) => AssistantRuntimeCatalog;
  prepareAttempt?: (
    tx: Transaction,
    organizationId: string,
    attemptId: string,
    conversationId: string,
    turnNumber: number,
  ) => Promise<ProviderAttempt>;
};

type Address = [actor: Actor, workspace: string, id: string];

export const bindAssistantTurnStore = ({ store, catalog, prepareAttempt }: Dependencies) => {
  const commit = async <T>(
    [actor, workspace, id]: Address,
    update: LockedTurnOperation,
    write: (operation: CheckpointOperation) => Promise<T>,
  ) => {
    const notifications: Array<() => Promise<unknown>> = [];
    const result = await write(async (tx, current, organizationId) => {
      const { state } = current;
      const window = state.historyWindow;
      const turns = turnCount(state);
      const tools = transactionalCatalog(tx, (db) =>
        catalog(actor, workspace, db, (notify) => notifications.push(notify)),
      );
      if (window) {
        tools.readObservation = (input) =>
          readWorkerObservation(tx, id, state.messages, window, input);
      }
      return update(current, {
        catalog: tools,
        prepareAttempt: async (attemptId) =>
          prepareAttempt?.(tx, organizationId, attemptId, id, turns),
        admission: {
          busy: () => assistantConversationBusy(tx, actor.userId),
          refusal: () => providerAdmissionRefusal(tx, organizationId),
          admit: () =>
            admitProviderCall(tx, { organizationId, userId: actor.userId, kind: "assistant_step" }),
        },
      });
    });
    if (result) {
      await Promise.all(notifications.map((notify) => notify()));
    }
    return result;
  };

  return {
    create: store.create,
    list: store.list,
    resume: store.resume,
    read: store.read,
    evidence: store.evidence,
    save: store.save,
    getConsent: store.getConsent,
    hasCurrentModelAttempt: store.hasCurrentModelAttempt,
    runLocked: (
      actor: Actor,
      workspace: string,
      id: string,
      revision: number | "latest",
      update: LockedTurnOperation,
      intent: CheckpointIntent,
      view: CheckpointView,
    ) =>
      commit([actor, workspace, id], update, (operation) =>
        store.runLocked(actor, workspace, id, revision, operation, intent, view),
      ),
    remove: (actor: Actor, workspace: string, id: string, update: LockedTurnOperation) =>
      commit([actor, workspace, id], update, (operation) =>
        store.remove(actor, workspace, id, operation),
      ),
    // The conversation may already be gone when its provider call releases the slot.
    finishAdmission: (actor: Actor, workspace: string, admissionId: string) =>
      store.inWorkspace(actor, workspace, (tx) => finishProviderCall(tx, admissionId)),
  };
};
