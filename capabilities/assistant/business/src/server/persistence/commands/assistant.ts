import { and, eq, sql } from "drizzle-orm";

import type { Transaction } from "@merit/db";
import {
  AssistantConversationBusy,
  assistantConversationBusy,
} from "@merit/organizations/provider-admission";
import {
  lockAssistantOwner,
  AssistantStoreError,
  hasAssistantConsent,
  type AssistantOwner,
} from "@merit/organizations/server/ai-consent";

import { conversationState } from "../../../domain/state";
import {
  ownedConversation,
  type AssistantCheckpoint,
  type CheckpointIntent,
  type CheckpointOperation,
} from "../assistant-conversations";
import { assistantConversations as conversations } from "../assistant-schema";
import {
  applyConsentStop,
  checkpointColumns,
  readCheckpoint,
  readStoredCheckpoint,
} from "../checkpoint";
import { writeCheckpointChildren } from "./checkpoint-children";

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
  const state = conversationState.parse(initial.state);
  const [row] = await tx
    .insert(conversations)
    .values({
      ...member,
      userId: owner.userId,
      ...checkpointColumns(state),
      status: initial.status,
    })
    .returning();
  if (!row) {
    throw new Error("Could not create assistant conversation");
  }
  await writeCheckpointChildren(tx, row.id, state);
  return readCheckpoint(tx, row, owner.slug);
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
  intent?: CheckpointIntent,
) => {
  const member = await lockAssistantOwner(
    tx,
    owner,
    "read_workspace",
    typeof change === "function" && intent !== "conversation" ? "update" : "share",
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
  const before = await readStoredCheckpoint(tx, current, owner.slug);
  // A command may mutate its working state. Preserve the committed rows for the delta below.
  const previous = structuredClone({
    messages: before.state.messages,
    sources: before.state.sources,
    groups: before.state.groups,
    dependencies: before.state.dependencies,
  });
  applyConsentStop(before, current.stoppedByConsent);
  const checkpoint =
    typeof change === "function" ? await change(tx, before, current.organizationId) : change;
  if (!checkpoint) {
    return readCheckpoint(tx, current, owner.slug, previous);
  }
  const state = conversationState.parse(checkpoint.state);
  // The user lock is held until this transaction commits.
  await refuseSecondRunningConversation(tx, owner.userId, current.status, checkpoint);
  // Stopping can reconcile a committed review even after consent has been withdrawn.
  if (intent === "stop" && checkpoint.status !== "stopped" && checkpoint.status !== "unavailable") {
    throw new Error("A stop must end the conversation's work.");
  }
  const [row] = await tx
    .update(conversations)
    .set({
      ...checkpointColumns(state),
      status: checkpoint.status,
      revision: sql`${conversations.revision} + 1`,
      updatedAt: sql`clock_timestamp()`,
    })
    .where(and(address, eq(conversations.revision, current.revision)))
    .returning();
  if (row) {
    await writeCheckpointChildren(tx, row.id, state, previous);
    return readCheckpoint(tx, row, owner.slug, previous);
  }
  // A confirmed grant command can itself revoke the chat's access.
  const [revoked] = await tx
    .select()
    .from(conversations)
    .where(and(address, eq(conversations.status, "unavailable")));
  if (revoked) {
    return readCheckpoint(tx, revoked, owner.slug);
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
