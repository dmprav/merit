import { z } from "zod";

import {
  conversationList,
  conversationSnapshot,
  shouldWatchConversation,
  savedEvidenceSchema,
  type Conversation,
  type Summary,
} from "@merit/assistant/conversation";
import { assistantStreamEvent, type AssistantCommand } from "@merit/assistant/wire";

import { AssistantRequestError, type ConversationClient } from "../contracts";

const failure = z.object({
  status: z.string(),
  reason: z.string().optional(),
  retryAt: z.string().optional(),
});

const readFrame = (frame: string, publish: (snapshot: Conversation) => void) => {
  const [name, data] = frame.split("\n");
  if (name === `event: ${assistantStreamEvent.unavailable}`) {
    throw new AssistantRequestError("not_found");
  }
  if (name === `event: ${assistantStreamEvent.paused}`) {
    return "complete";
  }
  if (name === `event: ${assistantStreamEvent.reconnect}`) {
    return "reconnect";
  }
  if (name === `event: ${assistantStreamEvent.conversation}` && data?.startsWith("data: ")) {
    const snapshot = conversationSnapshot.parse(JSON.parse(data.slice(6)));
    publish(snapshot);
    if (!shouldWatchConversation(snapshot)) {
      return "complete";
    }
  }
  return "continue";
};

const readSnapshots = async (
  response: Response,
  signal: AbortSignal,
  publish: (snapshot: Conversation) => void,
) => {
  if (!response.body) {
    throw new AssistantRequestError("unavailable");
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let reconnect: true | undefined;
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      pending += value;
      let boundary = pending.indexOf("\n\n");
      while (boundary >= 0) {
        const frame = pending.slice(0, boundary);
        pending = pending.slice(boundary + 2);
        const result = readFrame(frame, publish);
        if (result === "complete") {
          return false;
        }
        if (result === "reconnect") {
          reconnect = true;
        }
        boundary = pending.indexOf("\n\n");
      }
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  return reconnect;
};

/** All chat commands go through the same authenticated workspace endpoint. */
export const conversationClient = (workspace: string): ConversationClient => {
  const request = async (command: AssistantCommand, signal?: AbortSignal) => {
    const response = await fetch(`/api/assistant/${encodeURIComponent(workspace)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(command),
      signal,
    });
    if (!response.ok) {
      const problem = failure.parse(await response.json());
      throw new AssistantRequestError(problem.status, problem.reason, problem.retryAt);
    }
    return response;
  };

  return {
    async resume(signal?: AbortSignal) {
      const response = await request({ action: "resume" }, signal);
      return z.object({ id: z.string().nullable() }).parse(await response.json()).id;
    },
    async list(signal?: AbortSignal) {
      const entries: Summary[] = [];
      let after: { id: string; updatedAt: string } | undefined;
      do {
        const response = await request({ action: "list", limit: 100, after }, signal);
        const page = conversationList.parse(await response.json());
        entries.push(...page.entries);
        after = page.next ?? undefined;
      } while (after);
      return entries;
    },
    async open(id: string, signal?: AbortSignal) {
      return conversationSnapshot.parse(
        await (await request({ action: "open", id }, signal)).json(),
      );
    },
    async create() {
      return conversationSnapshot.parse(await (await request({ action: "create" })).json());
    },
    async change(id: string, decision) {
      return conversationSnapshot.parse(await (await request({ id, ...decision })).json());
    },
    async evidence(id: string, key: string, signal?: AbortSignal) {
      return savedEvidenceSchema.parse(
        await (await request({ action: "evidence", id, key }, signal)).json(),
      );
    },
    async watch(id: string, signal: AbortSignal, publish: (chat: Conversation) => void) {
      // The server emits full snapshots and periodically closes with a reconnect event.
      while (!signal.aborted) {
        const response = await request({ action: "watch", id }, signal);
        const reconnect = await readSnapshots(response, signal, publish);
        if (reconnect === false) {
          return;
        }
        if (!reconnect && !signal.aborted) {
          throw new AssistantRequestError("unavailable");
        }
      }
    },
  };
};
