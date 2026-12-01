import { and, desc, eq, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";

import { readAssistantOwner, type AssistantOwner } from "./assistant-access";
import { assistantConsents, assistantConversations as conversations } from "./assistant-schema";
import { authorizedWorkspaces } from "./scope";

type Row = typeof conversations.$inferSelect;

type AssistantStatus = Row["status"];

export type AssistantCheckpoint = { state: unknown; status: AssistantStatus };

export const storedConversation = (row: Row, workspaceSlug: string) => ({
  id: row.id,
  workspaceSlug,
  revision: row.revision,
  status: row.status,
  state: row.state,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

type StoredConversation = ReturnType<typeof storedConversation>;

export const ownedConversation = (
  userId: string,
  membership: { organizationId: string; membershipId: string },
) =>
  and(
    eq(conversations.organizationId, membership.organizationId),
    eq(conversations.userId, userId),
    eq(conversations.membershipId, membership.membershipId),
  );

export const readConversations = async (tx: Transaction, owner: AssistantOwner, id?: string) => {
  const member = await readAssistantOwner(tx, owner);
  if (!member) {
    return [];
  }
  const rows = await tx
    .select()
    .from(conversations)
    .where(
      and(
        ownedConversation(owner.userId, member),
        id === undefined ? undefined : eq(conversations.id, id),
      ),
    )
    .orderBy(desc(conversations.updatedAt), desc(conversations.id));
  return rows.map((row) => storedConversation(row, owner.slug));
};

/** Revision and status for a watch poll. The checkpoint stays on `readConversations`. */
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
    .innerJoin(assistantConsents, eq(assistantConsents.organizationId, workspace.id))
    .where(
      and(
        eq(conversations.id, id),
        eq(conversations.userId, owner.userId),
        eq(conversations.membershipId, workspace.membershipId),
        eq(conversations.status, "running"),
        sql`${conversations.state} #>> '{modelAttempt,id}' = ${attemptId}`,
      ),
    );
  return !!match;
};

export type CheckpointOperation = (
  tx: Transaction,
  conversation: StoredConversation,
  organizationId: string,
) => Promise<AssistantCheckpoint | null>;
