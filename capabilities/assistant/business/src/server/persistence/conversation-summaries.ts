import { and, desc, ne, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";
import { pageOf } from "@merit/db/paging";
import type { AssistantOwner } from "@merit/organizations/server/ai-consent";

import { assistantConversations as conversations, assistantMessages } from "./assistant-schema";
import { conversationScope } from "./conversation-scope";

type SummaryPage = { after?: { updatedAt: string; id: string }; limit?: number };

/** Check the dependencies of every candidate before selecting titles or applying the page limit. */
export const listConversations = async (
  tx: Transaction,
  owner: AssistantOwner,
  page: SummaryPage = {},
) => {
  const { workspace, owns, permitted } = conversationScope(tx, owner);
  const limit = page.limit ?? 25;
  const rows = await tx
    .select({
      id: conversations.id,
      status: conversations.status,
      revision: conversations.revision,
      // Preserve PostgreSQL's microseconds in the cursor across the JSON boundary.
      updatedAt: sql<string>`to_char(${conversations.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      lastInteractionAt: sql<
        string | null
      >`coalesce(${conversations.state}->>'lastInteractionAt', CASE WHEN (${conversations.state}->>'turns')::integer > 0 THEN to_char(${conversations.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END)`,
      title: sql<string | null>`(SELECT left(${assistantMessages.message}->>'text', 80)
      FROM ${assistantMessages} WHERE ${assistantMessages.conversationId} = ${conversations.id}
        AND ${assistantMessages.message}->>'role' = 'user' ORDER BY ${assistantMessages.position} LIMIT 1)`,
    })
    .from(conversations)
    .innerJoin(workspace, owns)
    .where(
      and(
        ne(conversations.status, "unavailable"),
        permitted,
        page.after &&
          sql`(${conversations.updatedAt}, ${conversations.id}) < (${page.after.updatedAt}::timestamptz, ${page.after.id})`,
      ),
    )
    .orderBy(desc(conversations.updatedAt), desc(conversations.id))
    .limit(limit + 1);
  return pageOf(rows, limit, ({ id, updatedAt }) => ({ id, updatedAt }));
};
