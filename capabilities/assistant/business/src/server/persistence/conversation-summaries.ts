import { and, desc, eq, exists, inArray, ne, notExists, or, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";
import { pageOf } from "@merit/db/paging";
import { authorizedWorkspaces } from "@merit/organizations/scope";
import type { AssistantOwner } from "@merit/organizations/server/ai-consent";
import { reviewerAssignmentAuthority } from "@merit/reviews/scope";

import { activeAssignmentStatuses } from "../../domain/tools";
import {
  assistantConversations as conversations,
  assistantDependencies as dependencies,
  assistantMessages,
} from "./assistant-schema";

type SummaryPage = { after?: { updatedAt: string; id: string }; limit?: number };

/** Check the dependencies of every candidate before selecting titles or applying the page limit. */
export const listConversations = async (
  tx: Transaction,
  owner: AssistantOwner,
  page: SummaryPage = {},
) => {
  const workspace = authorizedWorkspaces(tx, owner.userId, "read_workspace", owner.slug);
  const assignments = reviewerAssignmentAuthority(tx, owner.userId);
  const assignmentIsCurrent = exists(
    tx
      .select({ id: assignments.id })
      .from(assignments)
      .where(
        and(
          eq(assignments.id, dependencies.assignmentId),
          eq(assignments.organizationId, conversations.organizationId),
          or(
            sql`${dependencies.active} IS NOT TRUE`,
            inArray(assignments.status, [...activeAssignmentStatuses]),
          ),
          or(eq(dependencies.evidence, false), sql`${assignments.evidenceAvailable}`),
        ),
      ),
  );
  const deniedDependency = tx
    .select({ kind: dependencies.kind })
    .from(dependencies)
    .where(
      and(
        eq(dependencies.conversationId, conversations.id),
        sql`NOT CASE ${dependencies.kind}
      WHEN 'membership' THEN true
      WHEN 'grants' THEN ${workspace.canWorkOnGrants}
      WHEN 'team' THEN ${workspace.canViewTeam}
      WHEN 'reviewer' THEN ${workspace.canAssessGrants}
      WHEN 'assignment' THEN ${workspace.canAssessGrants} AND ${assignmentIsCurrent}
      ELSE false END`,
      ),
    );

  const limit = page.limit ?? 25;
  const rows = await tx
    .select({
      id: conversations.id,
      status: conversations.status,
      revision: conversations.revision,
      // Preserve PostgreSQL's microseconds in the cursor across the JSON boundary.
      updatedAt: sql<string>`to_char(${conversations.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      title: sql<string | null>`(SELECT left(${assistantMessages.message}->>'text', 80)
      FROM ${assistantMessages} WHERE ${assistantMessages.conversationId} = ${conversations.id}
        AND ${assistantMessages.message}->>'role' = 'user' ORDER BY ${assistantMessages.position} LIMIT 1)`,
    })
    .from(conversations)
    .innerJoin(
      workspace,
      and(
        eq(workspace.id, conversations.organizationId),
        eq(workspace.membershipId, conversations.membershipId),
      ),
    )
    .where(
      and(
        eq(conversations.userId, owner.userId),
        ne(conversations.status, "unavailable"),
        notExists(deniedDependency),
        page.after &&
          sql`(${conversations.updatedAt}, ${conversations.id}) < (${page.after.updatedAt}::timestamptz, ${page.after.id})`,
      ),
    )
    .orderBy(desc(conversations.updatedAt), desc(conversations.id))
    .limit(limit + 1);
  return pageOf(rows, limit, ({ id, updatedAt }) => ({ id, updatedAt }));
};
