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
  resume(signal?: AbortSignal): Promise<string | null>;
  list(signal?: AbortSignal): Promise<Summary[]>;
  open(id: string, signal?: AbortSignal): Promise<Conversation>;
  create(): Promise<Conversation>;
  change(id: string, decision: Decision): Promise<Conversation>;
  evidence(id: string, key: string, signal?: AbortSignal): Promise<Evidence>;
  watch(id: string, signal: AbortSignal, publish: (chat: Conversation) => void): Promise<void>;
};
