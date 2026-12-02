import { eq, getTableColumns, sql } from "drizzle-orm";
import { z } from "zod";

import type { Transaction } from "@merit/db";

import { conversationState, stopActions, type ConversationState } from "../../domain/state";
import {
  assistantActions,
  assistantConversations,
  assistantDependencies,
  assistantMessages,
  assistantSources,
} from "./assistant-schema";

type Row = typeof assistantConversations.$inferSelect;

// Only this codec knows the transcript representation. PostgreSQL owns access dependencies,
// the current model claim, and the action facts needed to discover recoverable work.
const checkpointHeader = z.object({ version: z.literal(1), groupIds: z.array(z.string()) });

export const checkpointColumns = (state: ConversationState) => {
  const {
    groups,
    dependencies: _dependencies,
    messages: _messages,
    sources: _sources,
    modelAttempt,
    ...turn
  } = state;
  return {
    state: { ...turn, version: 1 as const, groupIds: groups.map((group) => group.id) },
    modelAttemptId: modelAttempt?.id ?? null,
    modelAttemptUntil: modelAttempt?.until ?? null,
    modelAttemptSent: modelAttempt?.sent ?? null,
    stoppedByConsent: false,
  };
};

const storedConversation = (row: Row, workspaceSlug: string, state: ConversationState) => ({
  id: row.id,
  workspaceSlug,
  revision: row.revision,
  status: row.status,
  state,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export type StoredConversation = ReturnType<typeof storedConversation>;

type Dependency = Omit<typeof assistantDependencies.$inferSelect, "conversationId" | "position">;

type ActionRow = Omit<typeof assistantActions.$inferSelect, "conversationId">;

type History = Pick<ConversationState, "messages" | "sources">;

type CheckpointRow = Row & History & { dependencies: Dependency[]; actions: ActionRow[] };

const decode = (row: CheckpointRow) => {
  const { dependencies, actions, messages, sources } = row;
  const { groupIds } = checkpointHeader.parse(row.state);
  const groups = groupIds.map((id): { id: string; actions: unknown[] } => ({ id, actions: [] }));
  for (const action of actions) {
    const group = groups[action.groupPosition];
    if (!group || action.position !== group.actions.length) {
      throw new Error("Invalid assistant action order.");
    }
    group.actions.push({
      ...action.details,
      status: action.status,
      delivery: action.delivery ?? undefined,
      deliveryAttempt: action.deliveryAttempt ?? undefined,
    });
  }
  return conversationState.parse({
    ...row.state,
    messages,
    sources,
    groups,
    dependencies: dependencies.map(({ kind, assignmentId, evidence, active }) =>
      kind === "assignment"
        ? { kind, assignmentId, evidence, ...(active && { active }) }
        : { kind },
    ),
    modelAttempt:
      row.modelAttemptId === null
        ? undefined
        : {
            id: row.modelAttemptId,
            until: row.modelAttemptUntil,
            sent: row.modelAttemptSent ?? undefined,
          },
  });
};

// A single statement also binds all children to the parent revision inside a borrowed
// READ COMMITTED transaction. Child policies use the same parent RLS as the outer SELECT.
export const checkpointSelection = (previous?: History) => ({
  ...getTableColumns(assistantConversations),
  messages: sql<History["messages"]>`COALESCE((SELECT jsonb_agg(${assistantMessages.message}
    ORDER BY ${assistantMessages.position}) FROM ${assistantMessages}
    WHERE ${assistantMessages.conversationId} = ${assistantConversations.id}
    AND ${assistantMessages.position} >= ${previous?.messages.length ?? 0}), '[]'::jsonb)`,
  sources: sql<History["sources"]>`COALESCE((SELECT jsonb_agg(${assistantSources.source}
    ORDER BY ${assistantSources.position}) FROM ${assistantSources}
    WHERE ${assistantSources.conversationId} = ${assistantConversations.id}
    AND ${assistantSources.position} >= ${previous?.sources.length ?? 0}), '[]'::jsonb)`,
  dependencies: sql<Dependency[]>`COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'kind', ${assistantDependencies.kind}, 'assignmentId', ${assistantDependencies.assignmentId},
    'evidence', ${assistantDependencies.evidence}, 'active', ${assistantDependencies.active})
    ORDER BY ${assistantDependencies.position})
    FROM ${assistantDependencies} WHERE ${assistantDependencies.conversationId} = ${assistantConversations.id}), '[]'::jsonb)`,
  actions: sql<ActionRow[]>`COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'groupPosition', ${assistantActions.groupPosition}, 'position', ${assistantActions.position},
    'status', ${assistantActions.status}, 'details', ${assistantActions.details},
    'delivery', ${assistantActions.delivery}, 'deliveryAttempt', ${assistantActions.deliveryAttempt})
    ORDER BY ${assistantActions.groupPosition}, ${assistantActions.position})
    FROM ${assistantActions} WHERE ${assistantActions.conversationId} = ${assistantConversations.id}), '[]'::jsonb)`,
});

const decodeStoredCheckpoint = (row: CheckpointRow, slug: string) =>
  storedConversation(row, slug, decode(row));

// An administrator can stop a private conversation without reading the transcript.
export const applyConsentStop = (checkpoint: StoredConversation, stoppedByConsent: boolean) => {
  if (stoppedByConsent) {
    stopActions(checkpoint.state);
  }
  return checkpoint;
};

export const decodeCheckpoint = (row: CheckpointRow, slug: string) =>
  applyConsentStop(decodeStoredCheckpoint(row, slug), row.stoppedByConsent);

// The caller has locked the parent. Every writer takes that lock before changing the children.
const readCheckpointRow = async (tx: Transaction, row: Row, previous?: History) => {
  const [checkpoint] = await tx
    .select(checkpointSelection(previous))
    .from(assistantConversations)
    .where(eq(assistantConversations.id, row.id));
  if (!checkpoint) {
    throw new Error("Missing locked conversation.");
  }
  if (previous) {
    checkpoint.messages = previous.messages.concat(checkpoint.messages);
    checkpoint.sources = previous.sources.concat(checkpoint.sources);
  }
  return checkpoint;
};

export const readStoredCheckpoint = async (tx: Transaction, row: Row, slug: string) =>
  decodeStoredCheckpoint(await readCheckpointRow(tx, row), slug);

export const readCheckpoint = async (tx: Transaction, row: Row, slug: string, previous?: History) =>
  decodeCheckpoint(await readCheckpointRow(tx, row, previous), slug);
