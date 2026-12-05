import type { ConversationState } from "./state";

export const assistantStatuses = [
  "idle",
  "running",
  "awaiting_approval",
  "completed",
  "stopped",
  "failed",
  "unavailable",
] as const;

export type AssistantCheckpoint = {
  state: ConversationState;
  status: (typeof assistantStatuses)[number];
};

export const assistantStopStatuses = [
  "stopped",
  "unavailable",
] as const satisfies readonly AssistantCheckpoint["status"][];

export type StoredConversation = AssistantCheckpoint & {
  id: string;
  workspaceSlug: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type CheckpointView = "full" | "public" | "worker";

export type CheckpointSave = {
  revision: number;
  checkpoint: AssistantCheckpoint;
  view?: CheckpointView;
};

/** Workspace effects and new evidence dependencies must serialize with grant edits and revocation. */
export type CheckpointIntent = "conversation" | "workspace" | "stop";
