import { and, eq } from "drizzle-orm";

import type { Transaction } from "@merit/db";

import type { ConversationState } from "../../../domain/state";
import { assistantActions, assistantDependencies } from "../assistant-schema";

// A conversation can outlive many turns. Bound bind parameters in each statement.
const batchSize = 500;

type ChildState = Pick<ConversationState, "groups" | "dependencies">;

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
  materializeStop = false,
) => {
  await writeDependencies(tx, conversationId, state.dependencies, previous?.dependencies);

  for (
    let groupPosition = 0;
    groupPosition < Math.max(previous?.groups.length ?? 0, state.groups.length);
    groupPosition++
  ) {
    const old = previous?.groups[groupPosition]?.actions ?? [];
    const next = state.groups[groupPosition]?.actions ?? [];
    // A withdrawn consent was materialized on read. Its action rows still hold the pre-stop values.
    if (!materializeStop && JSON.stringify(old) === JSON.stringify(next)) {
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
