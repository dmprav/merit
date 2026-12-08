import { isDeepStrictEqual } from "node:util";

import { and, eq, inArray } from "drizzle-orm";

import type { Transaction } from "@merit/db";

import { messagePosition, type ConversationState } from "../../../domain/state";
import {
  assistantActions,
  assistantDependencies,
  assistantMessages,
  assistantMessageCitations,
  assistantSources,
} from "../assistant-schema";

// A conversation can outlive many turns. Bound bind parameters in each statement.
const batchSize = 500;

type ChildState = Pick<
  ConversationState,
  "groups" | "dependencies" | "messages" | "sources" | "historyWindow"
>;

// Positions are public observation handles. A checkpoint may only append to committed history.
const appendFrom = <T>(next: T[], previous: T[] | undefined) => {
  if (previous && !previous.every((item, index) => isDeepStrictEqual(item, next[index]))) {
    throw new Error("Assistant history is append-only.");
  }
  return previous?.length ?? 0;
};

const appendHistory = async (
  tx: Transaction,
  conversationId: string,
  state: ChildState,
  previous?: ChildState,
) => {
  for (
    let at = appendFrom(state.sources, previous?.sources);
    at < state.sources.length;
    at += batchSize
  ) {
    const rows = state.sources.slice(at, at + batchSize).map((source, index) => ({
      conversationId,
      position: at + index,
      source,
    }));
    await tx.insert(assistantSources).values(rows);
  }
  const firstPosition = previous
    ? messagePosition(previous.messages.length, previous.historyWindow)
    : 0;
  for (
    let at = appendFrom(state.messages, previous?.messages);
    at < state.messages.length;
    at += batchSize
  ) {
    const rows = state.messages.slice(at, at + batchSize).map((message, index) => {
      const position = firstPosition + at - (previous?.messages.length ?? 0) + index;
      if (message.role !== "tool") {
        return { conversationId, position, message };
      }
      const { input, result } = message;
      return {
        conversationId,
        position,
        message: {
          ...message,
          input: {},
          result: { status: result.status, phase: result.phase, delivery: result.delivery },
        },
        observation: { input, result },
      };
    });
    await tx.insert(assistantMessages).values(rows);
    const citations = rows.flatMap(({ message, position }) =>
      message.role === "tool"
        ? [...new Set(message.citations.map(({ key }) => key))].map((key) => ({
            conversationId,
            position,
            key,
          }))
        : [],
    );
    for (let offset = 0; offset < citations.length; offset += batchSize) {
      await tx
        .insert(assistantMessageCitations)
        .values(citations.slice(offset, offset + batchSize));
    }
  }
};

const writeDependencies = async (
  tx: Transaction,
  conversationId: string,
  dependencies: ConversationState["dependencies"],
  previous: ConversationState["dependencies"] | undefined,
) => {
  if (previous && JSON.stringify(previous) === JSON.stringify(dependencies)) {
    return;
  }
  if (previous?.length) {
    await tx
      .delete(assistantDependencies)
      .where(eq(assistantDependencies.conversationId, conversationId));
  }
  const rows = dependencies.map((dep, position) => ({ ...dep, position, conversationId }));
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    await tx.insert(assistantDependencies).values(rows.slice(offset, offset + batchSize));
  }
};

type Group = ChildState["groups"][number];

const groupActionChanges = (
  conversationId: string,
  groupPosition: number,
  old?: Group,
  next?: Group,
) => {
  const settled = new Set(old?.settled?.map(({ position }) => position));
  if ((settled.size && old?.id !== next?.id) || !isDeepStrictEqual(old?.settled, next?.settled)) {
    throw new Error("A worker cannot change a settled action.");
  }
  const removed: number[] = [];
  const changed: (typeof assistantActions.$inferInsert)[] = [];
  const length = Math.max(old?.actions.length ?? 0, next?.actions.length ?? 0) + settled.size;
  let visible = 0;
  for (let position = 0; position < length; position++) {
    if (settled.has(position)) {
      continue;
    }
    const before = old?.actions[visible];
    const after = next?.actions[visible];
    visible++;
    if (isDeepStrictEqual(before, after)) {
      continue;
    }
    if (before) {
      removed.push(position);
    }
    if (after) {
      const { id: actionId, status, delivery, deliveryAttempt, ...details } = after;
      changed.push({
        conversationId,
        groupPosition,
        position,
        actionId,
        status,
        delivery,
        deliveryAttempt,
        details,
      });
    }
  }
  return { removed, changed };
};

const writeGroupActions = async (
  tx: Transaction,
  conversationId: string,
  groupPosition: number,
  old?: Group,
  next?: Group,
) => {
  const { removed, changed } = groupActionChanges(conversationId, groupPosition, old, next);
  for (let offset = 0; offset < removed.length; offset += batchSize) {
    await tx
      .delete(assistantActions)
      .where(
        and(
          eq(assistantActions.conversationId, conversationId),
          eq(assistantActions.groupPosition, groupPosition),
          inArray(assistantActions.position, removed.slice(offset, offset + batchSize)),
        ),
      );
  }
  for (let offset = 0; offset < changed.length; offset += batchSize) {
    await tx.insert(assistantActions).values(changed.slice(offset, offset + batchSize));
  }
};

export const writeCheckpointChildren = async (
  tx: Transaction,
  conversationId: string,
  state: ChildState,
  previous?: ChildState,
) => {
  await appendHistory(tx, conversationId, state, previous);
  await writeDependencies(tx, conversationId, state.dependencies, previous?.dependencies);

  for (
    let groupPosition = 0;
    groupPosition < Math.max(previous?.groups.length ?? 0, state.groups.length);
    groupPosition++
  ) {
    await writeGroupActions(
      tx,
      conversationId,
      groupPosition,
      previous?.groups[groupPosition],
      state.groups[groupPosition],
    );
  }
};
