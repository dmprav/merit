import type { Conversation, Evidence, Summary } from "@merit/assistant/conversation";

/** Where the panel's width is kept between visits. */
export type PanelWidthStorage = {
  read: () => number | undefined;
  save: (width: number) => void;
};

type Decision =
  | { action: "start"; message: string; page?: string }
  | { action: "stop" }
  | { action: "approve"; previewId: string; actionIds: string[] }
  | { action: "decline"; previewId: string }
  | { action: "retry"; previewId: string; actionId: string };

export const unfinished = (status: Conversation["status"]) =>
  status === "running" || status === "awaiting_approval";

const lastInteraction = (chat: Summary) => Date.parse(chat.lastInteractionAt ?? chat.updatedAt);

export const resumeConversation = (entries: Summary[], now: number) => {
  const active = entries.find((chat) => unfinished(chat.status));
  if (active) {
    return active;
  }
  const recent = entries.filter((chat) => chat.title && now - lastInteraction(chat) <= 3_600_000);
  return recent.sort((a, b) => lastInteraction(b) - lastInteraction(a))[0];
};

export class AssistantRequestError extends Error {
  readonly status: string;
  readonly reason?: string;
  readonly retryAt?: string;
  constructor(status: string, reason?: string, retryAt?: string) {
    super(status);
    this.status = status;
    this.reason = reason;
    this.retryAt = retryAt;
  }
}

export type ConversationClient = {
  list(signal?: AbortSignal): Promise<Summary[]>;
  open(id: string, signal?: AbortSignal): Promise<Conversation>;
  create(): Promise<Conversation>;
  change(id: string, decision: Decision): Promise<Conversation>;
  evidence(id: string, key: string, signal?: AbortSignal): Promise<Evidence>;
  watch(id: string, signal: AbortSignal, publish: (chat: Conversation) => void): Promise<void>;
};
