import { expect, it } from "vite-plus/test";

import { initialState, publicState } from "../domain/state";
import { conversationList, conversationSnapshot, shouldWatchConversation } from "./conversation";

it("decodes the public checkpoint and preserves when a spending refusal can be retried", () => {
  const retryAt = "2026-12-03T08:30:00.000Z";
  const snapshot = {
    id: "chat",
    status: "failed",
    revision: 3,
    ...publicState(
      {
        ...initialState(),
        error: "Merit AI has reached its spending limit.",
        failure: { kind: "limit" as const, retryAt },
      },
      true,
    ),
  };
  expect(conversationSnapshot.parse(snapshot)).toEqual(snapshot);
});

it("preserves interaction time independently of checkpoint updates in recent conversations", () => {
  const entry = {
    id: "chat",
    status: "completed",
    revision: 3,
    title: "What changed?",
    updatedAt: "2026-12-02T09:00:00.000000Z",
    lastInteractionAt: "2026-12-02T08:30:00.000Z",
  };
  expect(conversationList.parse({ entries: [entry], next: null }).entries).toEqual([entry]);
});

it("observes assistant work and committed deliveries until they settle", () => {
  expect(shouldWatchConversation({ status: "running" })).toBe(true);
  expect(shouldWatchConversation({ status: "stopped", pendingDelivery: true })).toBe(true);
  expect(shouldWatchConversation({ status: "completed" })).toBe(false);
});
