import { and, eq, sql } from "drizzle-orm";

import type { AccessAction } from "@merit/access";
import { appUsers } from "@merit/auth/schema";
import type { Transaction } from "@merit/db";

import { organizationAuditActions } from "../../../domain/index";
import { AssistantStoreError, hasAssistantConsent, type AssistantOwner } from "../assistant-access";
import {
  ownedConversation,
  storedConversation,
  type AssistantCheckpoint,
  type CheckpointOperation,
} from "../assistant-conversations";
import { assistantConsents, assistantConversations as conversations } from "../assistant-schema";
import { memberships, organizations } from "../membership-schema";
import { AssistantConversationBusy, assistantConversationBusy } from "../provider-admission";
import { activeOrganization, membershipScope } from "../scope";
import { recordOrganizationEvent } from "./events";

// Take workspace locks first, as grant commands and team changes do. A callback that may
// run a grant command takes the exclusive lock up front to avoid lock upgrades.
const lockAssistantOwner = async (
  tx: Transaction,
  { userId, slug }: AssistantOwner,
  action: Extract<AccessAction, "read_workspace" | "configure_assistant">,
  mode: "share" | "update",
) => {
  const [org] = await tx
    .select({ id: organizations.id })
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
        membershipScope(action, org.id),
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

export const createConversation = async (
  tx: Transaction,
  owner: AssistantOwner,
  initial: AssistantCheckpoint,
) => {
  const member = await lockAssistantOwner(tx, owner, "read_workspace", "share");
  if (!member) {
    throw new AssistantStoreError("forbidden");
  }
  if (!(await hasAssistantConsent(tx, member.organizationId))) {
    throw new AssistantStoreError("consent_required");
  }
  const [row] = await tx
    .insert(conversations)
    .values({ ...member, userId: owner.userId, state: initial.state, status: initial.status })
    .returning();
  if (!row) {
    throw new Error("Could not create assistant conversation");
  }
  return storedConversation(row, owner.slug);
};

/** One person has one running conversation. Approval and a delivery retry take the same check. */
const refuseSecondRunningConversation = async (
  tx: Transaction,
  userId: string,
  currentStatus: string,
  checkpoint: AssistantCheckpoint,
) => {
  if (
    checkpoint.status === "running" &&
    currentStatus !== "running" &&
    (await assistantConversationBusy(tx, userId))
  ) {
    throw new AssistantConversationBusy();
  }
};

export const updateConversation = async (
  tx: Transaction,
  owner: AssistantOwner,
  id: string,
  revision: number | "latest",
  change: AssistantCheckpoint | CheckpointOperation,
  intent?: "stop",
) => {
  const member = await lockAssistantOwner(
    tx,
    owner,
    "read_workspace",
    typeof change === "function" ? "update" : "share",
  );
  if (!member) {
    return null;
  }
  const halting =
    typeof change !== "function" &&
    (change.status === "stopped" || change.status === "unavailable");
  if (intent !== "stop" && !halting && !(await hasAssistantConsent(tx, member.organizationId))) {
    return null;
  }
  const address = and(ownedConversation(owner.userId, member), eq(conversations.id, id));
  const expectedRevision = revision === "latest" ? undefined : eq(conversations.revision, revision);
  const [current] = await tx
    .select()
    .from(conversations)
    .where(and(address, expectedRevision))
    .for("update");
  if (!current || current.status === "unavailable") {
    return null;
  }
  const checkpoint =
    typeof change === "function"
      ? await change(tx, storedConversation(current, owner.slug), current.organizationId)
      : change;
  if (!checkpoint) {
    return storedConversation(current, owner.slug);
  }
  // The user lock is held until this transaction commits.
  await refuseSecondRunningConversation(tx, owner.userId, current.status, checkpoint);
  // Stopping can reconcile a committed review even after consent has been withdrawn.
  if (intent === "stop" && checkpoint.status !== "stopped" && checkpoint.status !== "unavailable") {
    throw new Error("A stop must end the conversation's work.");
  }
  const [row] = await tx
    .update(conversations)
    .set({
      state: checkpoint.state,
      status: checkpoint.status,
      revision: sql`${conversations.revision} + 1`,
      updatedAt: sql`clock_timestamp()`,
    })
    .where(and(address, eq(conversations.revision, current.revision)))
    .returning();
  if (row) {
    return storedConversation(row, owner.slug);
  }
  // A confirmed grant command can itself revoke the chat's access.
  const [revoked] = await tx
    .select()
    .from(conversations)
    .where(and(address, eq(conversations.status, "unavailable")));
  if (revoked) {
    return storedConversation(revoked, owner.slug);
  }
  throw new Error("Lost locked assistant conversation");
};

export const deleteConversation = async (
  tx: Transaction,
  owner: AssistantOwner,
  id: string,
  revision?: number,
) => {
  const member = await lockAssistantOwner(tx, owner, "read_workspace", "share");
  if (!member) {
    return false;
  }
  const result = await tx
    .delete(conversations)
    .where(
      and(
        ownedConversation(owner.userId, member),
        eq(conversations.id, id),
        revision === undefined ? undefined : eq(conversations.revision, revision),
      ),
    );
  return result.rowCount === 1;
};
