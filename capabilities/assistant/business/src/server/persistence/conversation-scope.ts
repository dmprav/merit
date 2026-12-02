import { and, eq, exists, inArray, notExists, or, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";
import { authorizedWorkspaces } from "@merit/organizations/scope";
import type { AssistantOwner } from "@merit/organizations/server/ai-consent";
import { reviewerAssignmentAuthority } from "@merit/reviews/scope";

import { activeAssignmentStatuses } from "../../domain/tools";
import {
  assistantConversations as conversations,
  assistantDependencies as dependencies,
} from "./assistant-schema";

/** Historical outputs and their titles require every permission the chat has used. */
export const conversationScope = (tx: Transaction, owner: AssistantOwner) => {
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

  return {
    workspace,
    owns: and(
      eq(workspace.id, conversations.organizationId),
      eq(workspace.membershipId, conversations.membershipId),
      eq(conversations.userId, owner.userId),
    ),
    permitted: notExists(deniedDependency),
  };
};
