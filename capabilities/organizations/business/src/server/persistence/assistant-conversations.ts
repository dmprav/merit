import { and, desc, eq, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";

import { readAssistantOwner, type AssistantOwner } from "./assistant-access";
import { assistantConversations as conversations } from "./assistant-schema";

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

/**
 * The index title: the first user message, trimmed and cut to 120 characters. Computed in SQL so
 * the checkpoint is not loaded for a list.
 */
const conversationTitle = sql<string>`coalesce(left(btrim((
  select entry.value->>'text'
  from jsonb_array_elements(
    case
      when jsonb_typeof(${conversations.state}->'messages') = 'array'
        then ${conversations.state}->'messages'
      else '[]'::jsonb
    end
  ) with ordinality as entry(value, ordinality)
  where entry.value->>'role' = 'user'
  order by entry.ordinality
  limit 1
)), 120), '')`;

export type AssistantSummary = {
  id: string;
  status: AssistantStatus;
  revision: number;
  updatedAt: string;
  title: string;
};

/** One query of conversation summaries. The checkpoint stays in the database. */
export const readConversationSummaries = async (
  tx: Transaction,
  owner: AssistantOwner,
): Promise<AssistantSummary[]> => {
  const member = await readAssistantOwner(tx, owner);
  if (!member) {
    return [];
  }
  const rows = await tx
    .select({
      id: conversations.id,
      status: conversations.status,
      revision: conversations.revision,
      updatedAt: conversations.updatedAt,
      title: conversationTitle,
    })
    .from(conversations)
    .where(ownedConversation(owner.userId, member))
    .orderBy(desc(conversations.updatedAt), desc(conversations.id));
  return rows.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() }));
};

/** Revision and status only. An unavailable conversation is already closed to its owner. */
export const readConversationHead = async (tx: Transaction, owner: AssistantOwner, id: string) => {
  const member = await readAssistantOwner(tx, owner);
  if (!member) {
    return null;
  }
  const [row] = await tx
    .select({ revision: conversations.revision, status: conversations.status })
    .from(conversations)
    .where(and(ownedConversation(owner.userId, member), eq(conversations.id, id)));
  if (!row || row.status === "unavailable") {
    return null;
  }
  return row;
};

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

export type CheckpointOperation = (
  tx: Transaction,
  conversation: StoredConversation & { organizationId: string },
) => Promise<AssistantCheckpoint | null>;
