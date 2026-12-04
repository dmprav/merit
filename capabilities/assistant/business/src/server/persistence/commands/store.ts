import { sql } from "drizzle-orm";

import type { DatabaseRunner, Transaction } from "@merit/db";
import type { Actor } from "@merit/identity";
import {
  setWorkspaceAiConsent,
  hasAssistantConsent,
  readAssistantOwner,
  type AssistantOwner,
} from "@merit/organizations/server/ai-consent";
import { readWorkspace, writeWorkspace } from "@merit/organizations/transactions";

import type {
  AssistantCheckpoint,
  CheckpointIntent,
  CheckpointView,
} from "../../../domain/checkpoint";
import { initialState } from "../../../domain/state";
import {
  hasCurrentModelAttempt,
  readConversationHead,
  readConversation,
  type CheckpointOperation,
} from "../assistant-conversations";
import { listConversations, resumeConversationId } from "../conversation-summaries";
import { createConversation, deleteConversation, updateConversation } from "./assistant";
import { readSavedEvidence } from "./evidence";

export { AssistantStoreError } from "@merit/organizations/server/ai-consent";
export { AssistantConversationBusy } from "@merit/organizations/provider-admission";
export type { AssistantCheckpoint } from "../../../domain/checkpoint";
export { bindAssistantTurnStore } from "./turn-store";

const readConsent = async (tx: Transaction, owner: AssistantOwner) => {
  const member = await readAssistantOwner(tx, owner);
  return !!member && hasAssistantConsent(tx, member.organizationId);
};

export const createAssistantStore = (database: DatabaseRunner) => {
  const scoped = <T>(
    transaction: typeof writeWorkspace,
    actor: Actor,
    slug: string,
    operation: (tx: Transaction, owner: AssistantOwner) => Promise<T>,
  ) =>
    database((db) =>
      transaction(db, actor.userId, slug, (tx) => operation(tx, { ...actor, slug })),
    );

  return {
    getConsent: (actor: Actor, slug: string) => scoped(readWorkspace, actor, slug, readConsent),
    hasCurrentModelAttempt: (actor: Actor, slug: string, id: string, attemptId: string) =>
      scoped(readWorkspace, actor, slug, (tx, owner) =>
        hasCurrentModelAttempt(tx, owner, id, attemptId),
      ),
    /** Run work in the workspace's own transaction, without reading or locking any conversation; it must not touch conversation rows. */
    inWorkspace: <T>(actor: Actor, slug: string, operation: (tx: Transaction) => Promise<T>) =>
      scoped(writeWorkspace, actor, slug, (tx) => operation(tx)),
    setConsent: (actor: Actor, slug: string, enabled: boolean) =>
      setWorkspaceAiConsent(database, actor, slug, enabled),
    create: (
      actor: Actor,
      slug: string,
      initial: AssistantCheckpoint = { status: "idle", state: initialState() },
    ) => scoped(writeWorkspace, actor, slug, (tx, owner) => createConversation(tx, owner, initial)),
    read: (actor: Actor, slug: string, id: string, view?: CheckpointView) =>
      scoped(readWorkspace, actor, slug, (tx, owner) => readConversation(tx, owner, id, view)),
    evidence: (actor: Actor, slug: string, id: string, key: string) =>
      scoped(writeWorkspace, actor, slug, (tx, owner) => readSavedEvidence(tx, owner, id, key)),
    head: (actor: Actor, slug: string, id: string) =>
      scoped(readWorkspace, actor, slug, (tx, owner) => readConversationHead(tx, owner, id)),
    resume: (actor: Actor, slug: string) =>
      scoped(readWorkspace, actor, slug, resumeConversationId),
    list: (actor: Actor, slug: string, page?: Parameters<typeof listConversations>[2]) =>
      scoped(readWorkspace, actor, slug, (tx, owner) => listConversations(tx, owner, page)),
    save: (
      actor: Actor,
      slug: string,
      id: string,
      revision: number,
      change: AssistantCheckpoint,
      view?: CheckpointView,
    ) =>
      scoped(writeWorkspace, actor, slug, (tx, owner) =>
        updateConversation(tx, owner, id, revision, change, undefined, view),
      ),
    runLocked: (
      actor: Actor,
      slug: string,
      id: string,
      revision: number | "latest",
      change: CheckpointOperation,
      intent?: CheckpointIntent,
      view?: CheckpointView,
    ) =>
      scoped(writeWorkspace, actor, slug, (tx, owner) =>
        updateConversation(tx, owner, id, revision, change, intent, view),
      ),
    remove: (actor: Actor, slug: string, id: string, guard?: number | CheckpointOperation) =>
      scoped(writeWorkspace, actor, slug, async (tx, owner) => {
        if (typeof guard === "function") {
          await updateConversation(tx, owner, id, "latest", guard, "stop");
          return deleteConversation(tx, owner, id);
        }
        return deleteConversation(tx, owner, id, guard);
      }),
    needingWork: (limit = 50, after = "") =>
      database(
        async (db) =>
          (
            await db.execute<{
              userId: string;
              workspaceSlug: string;
              id: string;
              revision: number;
            }>(sql`select * from merit_assistant_conversations_needing_work(${limit},${after})`)
          ).rows,
      ),
  };
};
