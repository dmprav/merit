import { and, desc, eq } from "drizzle-orm";

import type { Transaction } from "@merit/db";
import { authorizedWorkspaces, workspaceHasAiConsent } from "@merit/organizations/scope";
import { readAssistantOwner, type AssistantOwner } from "@merit/organizations/server/ai-consent";

import type { ConversationState } from "../../domain/state";
import { assistantConversations as conversations } from "./assistant-schema";
import { checkpointSelection, decodeCheckpoint, type StoredConversation } from "./checkpoint";

type Row = typeof conversations.$inferSelect;

type AssistantStatus = Row["status"];

export type AssistantCheckpoint = { state: ConversationState; status: AssistantStatus };

export const ownedConversation = (
  userId: string,
  membership: { organizationId: string; membershipId: string },
) =>
  and(
    eq(conversations.organizationId, membership.organizationId),
    eq(conversations.userId, userId),
    eq(conversations.membershipId, membership.membershipId),
  );

export const readConversation = async (tx: Transaction, owner: AssistantOwner, id: string) => {
  const member = await readAssistantOwner(tx, owner);
  if (!member) {
    return null;
  }
  const [row] = await tx
    .select(checkpointSelection())
    .from(conversations)
    .where(and(ownedConversation(owner.userId, member), eq(conversations.id, id)));
  return row ? decodeCheckpoint(row, owner.slug) : null;
};

export const listConversations = async (tx: Transaction, owner: AssistantOwner) => {
  const member = await readAssistantOwner(tx, owner);
  if (!member) {
    return [];
  }
  return tx
    .select({ id: conversations.id, status: conversations.status })
    .from(conversations)
    .where(ownedConversation(owner.userId, member))
    .orderBy(desc(conversations.updatedAt), desc(conversations.id));
};

/** Revision and status for a watch poll. The checkpoint stays on `readConversation`. */
export const readConversationHead = async (tx: Transaction, owner: AssistantOwner, id: string) => {
  const member = await readAssistantOwner(tx, owner);
  if (!member) {
    return null;
  }
  const [row] = await tx
    .select({ revision: conversations.revision, status: conversations.status })
    .from(conversations)
    .where(and(ownedConversation(owner.userId, member), eq(conversations.id, id)));
  return row ?? null;
};

/** Chat invalidation and consent changes commit before a worker can observe them here. */
export const hasCurrentModelAttempt = async (
  tx: Transaction,
  owner: AssistantOwner,
  id: string,
  attemptId: string,
) => {
  const workspace = authorizedWorkspaces(tx, owner.userId, "read_workspace", owner.slug);
  const [match] = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .innerJoin(workspace, eq(workspace.id, conversations.organizationId))

    .where(
      and(
        eq(conversations.id, id),
        eq(conversations.userId, owner.userId),
        eq(conversations.membershipId, workspace.membershipId),
        eq(conversations.status, "running"),
        eq(conversations.modelAttemptId, attemptId),
        workspaceHasAiConsent(workspace.id),
      ),
    );
  return !!match;
};

/** Workspace effects and new evidence dependencies must serialize with grant edits and revocation. */
export type CheckpointIntent = "conversation" | "workspace" | "stop";

export type CheckpointOperation = (
  tx: Transaction,
  conversation: StoredConversation,
  organizationId: string,
) => Promise<AssistantCheckpoint | null>;
