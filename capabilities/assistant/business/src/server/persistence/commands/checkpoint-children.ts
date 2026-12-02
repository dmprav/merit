import { isDeepStrictEqual } from "node:util";

import { and, eq } from "drizzle-orm";

import type { Transaction } from "@merit/db";

import { messagePosition, type ConversationState } from "../../../domain/state";
import {
  assistantActions,
  assistantDependencies,
  assistantMessages,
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
  }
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
    const old = previous?.groups[groupPosition]?.actions ?? [];
    const next = state.groups[groupPosition]?.actions ?? [];
    if (JSON.stringify(old) === JSON.stringify(next)) {
      continue;
    }
    if (old.length) {
      await tx
        .delete(assistantActions)
        .where(
          and(
            eq(assistantActions.conversationId, conversationId),
            eq(assistantActions.groupPosition, groupPosition),
          ),
        );
    }
    const actions = next.map(({ status, delivery, deliveryAttempt, ...details }, position) => ({
      conversationId,
      groupPosition,
      position,
      status,
      delivery,
      deliveryAttempt,
      details,
    }));
    for (let offset = 0; offset < actions.length; offset += batchSize) {
      await tx.insert(assistantActions).values(actions.slice(offset, offset + batchSize));
    }
  }
};
