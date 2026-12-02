import { eq, getTableColumns, sql } from "drizzle-orm";
import { z } from "zod";

import type { Transaction } from "@merit/db";

import { modelHistoryLimits } from "../../domain/history";
import {
  conversationState,
  stopActions,
  messagePosition,
  turnCount,
  type ConversationState,
  type Message,
} from "../../domain/state";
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
    historyWindow,
    ...turn
  } = state;
  const lastUser = state.messages.findLastIndex((item) => item.role === "user");
  return {
    state: {
      ...turn,
      version: 1 as const,
      groupIds: groups.map((group) => group.id),
      messageCount: messagePosition(state.messages.length, historyWindow),
      turns: turnCount(state),
      turnStart: lastUser < 0 ? 0 : messagePosition(lastUser, historyWindow),
    },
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

type StoredAction = typeof assistantActions.$inferSelect;

type ActionRow = Omit<StoredAction, "conversationId" | "details"> & {
  details: StoredAction["details"] | null;
};

export type CheckpointView = "full" | "public" | "worker";

type History = Pick<ConversationState, "messages" | "sources" | "historyWindow">;

type CheckpointRow = Row &
  Pick<History, "sources"> & {
    entries: [number, Message][];
    dependencies: Dependency[];
    actions: ActionRow[];
  };

const decode = (row: CheckpointRow, view: CheckpointView, previous?: History) => {
  const { dependencies, actions, entries, sources } = row;
  const { groupIds } = checkpointHeader.parse(row.state);
  const groups = groupIds.map((id): { id: string; actions: unknown[]; settled: unknown[] } => ({
    id,
    actions: [],
    settled: [],
  }));
  for (const action of actions) {
    const group = groups[action.groupPosition];
    if (!group || action.position !== group.actions.length + group.settled.length) {
      throw new Error("Invalid assistant action order.");
    }
    if (!action.details) {
      group.settled.push({ id: action.actionId, status: action.status, position: action.position });
      continue;
    }
    group.actions.push({
      ...action.details,
      id: action.actionId,
      status: action.status,
      delivery: action.delivery ?? undefined,
      deliveryAttempt: action.deliveryAttempt ?? undefined,
    });
  }
  const state = conversationState.parse({
    ...row.state,
    messages: entries.map(([, message]) => message),
    sources,
    groups: groups.map(({ id, actions, settled }) => ({
      id,
      actions,
      ...(settled.length && { settled }),
    })),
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
  const positions = entries.map(([position]) => position);
  if (previous) {
    state.messages = previous.messages.concat(state.messages);
    state.sources = previous.sources.concat(state.sources);
  }
  if (view === "worker") {
    state.historyWindow = {
      positions: (previous?.historyWindow?.positions ?? []).concat(positions),
      total: row.state.messageCount,
      turns: row.state.turns,
    };
  }
  return state;
};

// The parent revision owns the message count and turn start. Enumerate exactly those positions
// before fetching payloads. The lateral point lookup keeps a long chat off the outer scan.
const messageCount = sql`(${assistantConversations.state}->>'messageCount')::int`;
const workerMessages = sql`FROM (
  SELECT generate_series(least((${assistantConversations.state}->>'turnStart')::int,
    greatest(0, ${messageCount} - ${modelHistoryLimits.recent})), ${messageCount} - 1) AS position
  UNION (SELECT outcome.position FROM ${assistantMessages} outcome
    WHERE outcome.conversation_id = ${assistantConversations.id}
    AND (outcome.message->'result'->>'phase' = 'execution' OR outcome.message->'result' ? 'delivery')
    ORDER BY outcome.position DESC LIMIT ${modelHistoryLimits.outcomes})
) wanted CROSS JOIN LATERAL (
  SELECT stored.position, stored.message, stored.observation FROM ${assistantMessages} stored
  WHERE stored.conversation_id = ${assistantConversations.id} AND stored.position = wanted.position
  OFFSET 0
) m`;

const actionPayload = sql`jsonb_build_object('details', ${assistantActions.details},
  'delivery', ${assistantActions.delivery}, 'deliveryAttempt', ${assistantActions.deliveryAttempt})`;

// A stopped delivery can still settle. For other finished actions PostgreSQL can skip the
// preview and result JSONB entirely, even when they live in TOAST storage.
const workerActionPayload = sql`CASE WHEN ${assistantActions.status} IN ('waiting','approved','reviewing','delivering')
  OR (${assistantActions.status} = 'stopped' AND ${assistantActions.delivery} IS NOT NULL AND ${assistantActions.deliveryAttempt} IS NOT NULL)
  THEN ${actionPayload} ELSE '{}'::jsonb END`;

// A single statement also binds all children to the parent revision inside a borrowed
// READ COMMITTED transaction. Child policies use the same parent RLS as the outer SELECT.
export const checkpointSelection = (view: CheckpointView = "full", previous?: History) => ({
  ...getTableColumns(assistantConversations),
  entries: sql<CheckpointRow["entries"]>`COALESCE((SELECT jsonb_agg(
    jsonb_build_array(m.position, ${view === "public" ? sql`m.message` : sql`m.message || COALESCE(m.observation, '{}'::jsonb)`})
    ORDER BY m.position) ${
      !previous && view === "worker"
        ? workerMessages
        : sql`FROM ${assistantMessages} m WHERE m.conversation_id = ${assistantConversations.id}
    AND m.position >= ${previous ? messagePosition(previous.messages.length, previous.historyWindow) : 0}`
    }), '[]'::jsonb)`,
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
    'actionId', ${assistantActions.actionId}, 'status', ${assistantActions.status})
    || ${view === "worker" ? workerActionPayload : actionPayload}
    ORDER BY ${assistantActions.groupPosition}, ${assistantActions.position})
    FROM ${assistantActions} WHERE ${assistantActions.conversationId} = ${assistantConversations.id}), '[]'::jsonb)`,
});

const decodeStoredCheckpoint = (
  row: CheckpointRow,
  slug: string,
  view: CheckpointView,
  previous?: History,
) => storedConversation(row, slug, decode(row, view, previous));

// An administrator can stop a private conversation without reading the transcript.
export const applyConsentStop = (checkpoint: StoredConversation, stoppedByConsent: boolean) => {
  if (stoppedByConsent) {
    stopActions(checkpoint.state);
  }
  return checkpoint;
};

export const decodeCheckpoint = (
  row: CheckpointRow,
  slug: string,
  view: CheckpointView = "full",
  previous?: History,
) => applyConsentStop(decodeStoredCheckpoint(row, slug, view, previous), row.stoppedByConsent);

// The caller has locked the parent. Every writer takes that lock before changing the children.
const readCheckpointRow = async (
  tx: Transaction,
  row: Row,
  view: CheckpointView,
  previous?: History,
) => {
  const [checkpoint] = await tx
    .select(checkpointSelection(view, previous))
    .from(assistantConversations)
    .where(eq(assistantConversations.id, row.id));
  if (!checkpoint) {
    throw new Error("Missing locked conversation.");
  }
  return checkpoint;
};

export const readStoredCheckpoint = async (
  tx: Transaction,
  row: Row,
  slug: string,
  view: CheckpointView,
) => decodeStoredCheckpoint(await readCheckpointRow(tx, row, view), slug, view);

export const readCheckpoint = async (
  tx: Transaction,
  row: Row,
  slug: string,
  view: CheckpointView = "full",
  previous?: History,
) => decodeCheckpoint(await readCheckpointRow(tx, row, view, previous), slug, view, previous);
