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
import { assistantMessageCitations, assistantMessages } from "./assistant-schema";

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
    const pending = appended.flatMap((item, index) =>
      item.role === "tool" &&
      item.name !== observationTool.name &&
      item.citations.some(({ key }) => key === observation)
        ? [window.total + index]
        : [],
    );
    const matches = await tx.execute<{ position: number }>(sql`SELECT position FROM (
        SELECT c.position FROM ${assistantMessageCitations} c
          JOIN ${assistantMessages} m USING (conversation_id, position)
          WHERE c.conversation_id = ${conversationId} AND c.key = ${observation} AND c.position < ${window.total}
            AND m.message->>'name' <> ${observationTool.name}
        UNION ALL SELECT unnest(${sql.param(pending)}::integer[])
      ) matches ORDER BY position OFFSET ${occurrence} LIMIT 2`);
    position = matches.rows[0]?.position;
    hasNext = matches.rows.length > 1;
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
