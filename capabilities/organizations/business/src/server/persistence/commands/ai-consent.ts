import { and, eq, sql } from "drizzle-orm";

import type { AccessAction } from "@merit/access";
import { appUsers } from "@merit/auth/schema";
import type { Transaction } from "@merit/db";

import { organizationAuditActions } from "../../../domain/index";
import { AssistantStoreError, hasAssistantConsent, type AssistantOwner } from "../assistant-access";
import { assistantConsents } from "../assistant-schema";
import { memberships, organizations } from "../membership-schema";
import { activeOrganization, membershipScope } from "../scope";
import { recordOrganizationEvent } from "./audit-events";

// Take workspace locks first, as grant commands and team changes do. A callback that may
// run a grant command takes the exclusive lock up front to avoid lock upgrades.
export const lockAssistantOwner = async (
  tx: Transaction,
  { userId, slug }: AssistantOwner,
  action: Extract<AccessAction, "read_workspace" | "configure_assistant">,
  mode: "share" | "update",
) => {
  const [org] = await tx
    .select({ id: organizations.id, kind: organizations.kind })
    .from(organizations)
    .where(and(eq(organizations.slug, slug), activeOrganization))
    .for(mode);
  if (!org) {
    return undefined;
  }
  const [member] = await tx
    .select({ organizationId: memberships.organizationId, membershipId: memberships.id })
    .from(memberships)
    .innerJoin(appUsers, eq(appUsers.id, memberships.userId))
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.organizationId, org.id),
        membershipScope(org.kind === "demo" ? "read_workspace" : action, org.id),
      ),
    )
    .for("share", { of: [memberships, appUsers] });
  return member;
};

type EndingReview = { organizationId: string; runId: string };

export const changeAssistantConsent = async (
  tx: Transaction,
  owner: AssistantOwner,
  enabled: boolean,
): Promise<{ enabled: boolean; ending: string[]; endingReviews?: EndingReview[] }> => {
  const member = await lockAssistantOwner(tx, owner, "configure_assistant", "update");
  if (!member) {
    throw new AssistantStoreError("forbidden");
  }
  if ((await hasAssistantConsent(tx, member.organizationId)) === enabled) {
    return { enabled, ending: [] };
  }
  const scope = "merit_ai";
  await recordOrganizationEvent(tx, {
    organizationId: member.organizationId,
    actor: owner,
    action: enabled
      ? organizationAuditActions.assistantConsentGranted
      : organizationAuditActions.assistantConsentRevoked,
    target: { type: "organization", id: member.organizationId, name: null },
    details: { scope },
  });
  if (enabled) {
    await tx
      .insert(assistantConsents)
      .values({ organizationId: member.organizationId, grantedBy: owner.userId, scope });
    return { enabled, ending: [] };
  }
  // The administrator's own transaction stops every running chat and learns which ones,
  // before consent is gone. Chats stay private; only their ids come back.
  const running = await tx.execute<{ id: string }>(
    sql`select merit_stop_workspace_assistant_turns() as id`,
  );
  const reviews = await tx.execute<EndingReview>(
    sql`select * from merit_workspace_active_ai_review_runs()`,
  );
  await tx
    .delete(assistantConsents)
    .where(eq(assistantConsents.organizationId, member.organizationId));
  return {
    enabled,
    ending: running.rows.map((row) => row.id),
    ...(reviews.rows.length ? { endingReviews: reviews.rows } : {}),
  };
};
