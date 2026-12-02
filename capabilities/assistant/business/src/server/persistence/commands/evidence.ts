import { and, eq, ne, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";
import type { AssistantOwner } from "@merit/organizations/server/ai-consent";

import { savedEvidenceSchema } from "../../../domain/state";
import {
  assistantActions,
  assistantConversations as conversations,
  assistantMessageCitations,
  assistantMessages,
  assistantSources,
} from "../assistant-schema";
import { conversationScope } from "../conversation-scope";

/** An evidence read may settle previously committed review work before returning its receipt. */
export const readSavedEvidence = async (
  tx: Transaction,
  owner: AssistantOwner,
  id: string,
  key: string,
) => {
  const { workspace, owns, permitted } = conversationScope(tx, owner);
  const gate = tx
    .select({
      id: conversations.id,
      revision: conversations.revision,
      permitted: sql<boolean>`${permitted}`.as("permitted"),
      settle: sql<boolean>`${conversations.status} = 'stopped' AND EXISTS (
      SELECT 1 FROM ${assistantActions} WHERE conversation_id = ${conversations.id} AND status = 'reviewing'
    )`.as("settle"),
    })
    .from(conversations)
    .innerJoin(workspace, owns)
    .where(and(eq(conversations.id, id), ne(conversations.status, "unavailable")))
    .as("evidence_access");

  // Permission, the citation, and its observations all belong to one PostgreSQL snapshot.
  const [row] = await tx
    .select({
      revision: gate.revision,
      permitted: gate.permitted,
      settle: gate.settle,
      evidence: sql<unknown>`CASE WHEN ${gate.permitted} AND NOT ${gate.settle} THEN (
      SELECT jsonb_build_object('citation', source, 'observations', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('name', message->>'name',
          'input', COALESCE(observation->'input', message->'input'),
          'result', COALESCE(observation->'result', message->'result')) ORDER BY position)
        FROM ${assistantMessageCitations} c JOIN ${assistantMessages} m USING (conversation_id, position)
        WHERE c.conversation_id = ${gate.id} AND c.key = ${key}
      ), '[]'::jsonb)) FROM ${assistantSources}
      WHERE conversation_id = ${gate.id} AND citation_key = ${key}
      ORDER BY position LIMIT 1
    ) END`,
    })
    .from(gate);

  if (row && !row.permitted) {
    // Match the revision whose dependency failed, just as a full conversation read does.
    await tx
      .update(conversations)
      .set({
        status: "unavailable",
        revision: sql`${conversations.revision} + 1`,
        updatedAt: sql`clock_timestamp()`,
      })
      .where(
        and(
          eq(conversations.id, id),
          eq(conversations.userId, owner.userId),
          eq(conversations.revision, row.revision),
        ),
      );
  }
  return row?.permitted && row.settle
    ? { status: "settle" as const }
    : {
        status: "ready" as const,
        evidence: savedEvidenceSchema.nullable().parse(row?.evidence ?? null),
      };
};
