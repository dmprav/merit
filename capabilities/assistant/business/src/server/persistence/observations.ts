import { sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";

import {
  observationAddress,
  observationPage,
  observationTool,
  unavailableObservation,
} from "../../domain/observation";
import {
  conversationMessage,
  type ConversationState,
  type HistoryWindow,
} from "../../domain/state";
import { assistantMessages } from "./assistant-schema";

/** A worker consults committed evidence and then receipts appended in this same decision batch. */
export const readWorkerObservation = async (
  tx: Transaction,
  conversationId: string,
  messages: ConversationState["messages"],
  window: HistoryWindow,
  input: Record<string, unknown>,
) => {
  const parsed = observationAddress.safeParse(input);
  if (!parsed.success) {
    return unavailableObservation();
  }
  const { observation, occurrence = 0 } = parsed.data;
  const appended = messages.slice(window.positions.length);
  const own = sql`conversation_id = ${conversationId} AND position < ${window.total}`;
  let position = typeof observation === "number" ? observation : undefined;
  let hasNext = false;
  if (typeof observation === "string") {
    const matches = sql`${own} AND message->>'role' = 'tool' AND message->>'name' <> ${observationTool.name}
      AND message->'citations' @> ${JSON.stringify([{ key: observation }])}::jsonb`;
    const count = await tx.execute<{ total: number }>(sql`SELECT count(*)::int AS total
      FROM ${assistantMessages} WHERE ${matches}`);
    const committed = count.rows[0]?.total ?? 0;
    const pending = appended.flatMap((item, index) =>
      item.role === "tool" &&
      item.name !== observationTool.name &&
      item.citations.some(({ key }) => key === observation)
        ? [window.total + index]
        : [],
    );
    hasNext = occurrence + 1 < committed + pending.length;
    if (occurrence < committed) {
      const match = await tx.execute<{
        position: number;
      }>(sql`SELECT position FROM ${assistantMessages}
        WHERE ${matches} ORDER BY position OFFSET ${occurrence} LIMIT 1`);
      position = match.rows[0]?.position;
    } else {
      position = pending[occurrence - committed];
    }
  } else if (occurrence !== 0) {
    return unavailableObservation();
  }
  if (position === undefined) {
    return unavailableObservation();
  }
  const loaded =
    position < window.total
      ? messages[window.positions.indexOf(position)]
      : appended[position - window.total];
  if (loaded || position >= window.total) {
    return observationPage(parsed.data, position, loaded, hasNext);
  }
  const found = await tx.execute<{
    message: unknown;
  }>(sql`SELECT message || COALESCE(observation, '{}'::jsonb) AS message
    FROM ${assistantMessages} WHERE ${own} AND position = ${position}`);
  const message = found.rows[0] && conversationMessage.parse(found.rows[0].message);
  return observationPage(parsed.data, position, message, hasNext);
};
