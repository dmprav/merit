import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import {
  answeredConversation,
  assistantFixture,
  type emptyConversation,
  offeredConversation,
} from "../../../../tests/assistant-fixture";
import { AssistantRequestError, resumeConversation } from "../contracts";
import { useMeritAiChat } from "./use-merit-ai-chat";

it("restores unfinished work before the most recent finished chat", () => {
  const now = Date.now();
  const first = {
    id: "new",
    revision: 2,
    status: "completed" as const,
    title: "Today",
    updatedAt: new Date(now).toISOString(),
  };
  const old = {
    ...first,
    id: "old",
    status: "awaiting_approval" as const,
    updatedAt: new Date(now - 4 * 3_600_000).toISOString(),
  };
  expect(resumeConversation([first, old], now)?.id).toBe("old");
  expect(resumeConversation([first], now)?.id).toBe("new");
  expect(resumeConversation([first], now + 3_600_000)?.id).toBe("new");
  expect(resumeConversation([first], now + 3_600_001)).toBeUndefined();
  expect(resumeConversation([{ ...first, lastInteractionAt: old.updatedAt }], now)).toBeUndefined();
  expect(resumeConversation([{ ...first, title: null }], now)).toBeUndefined();
});

it("retains a failed draft and reuses the created chat on retry", async () => {
  const client = assistantFixture();
  const create = vi.spyOn(client, "create");
  vi.spyOn(client, "change").mockRejectedValueOnce(
    new AssistantRequestError("rate_limited", "budget"),
  );
  const { result } = renderHook(() => useMeritAiChat(client, true));
  await waitFor(() => expect(result.current.busy).toBe(false));
  act(() => result.current.setDraft("Explain the change"));
  await act(() => result.current.send(result.current.draft));
  expect(result.current.draft).toBe("Explain the change");
  expect(result.current.error?.reason).toBe("budget");
  await act(() => result.current.send(result.current.draft));
  expect(result.current.draft).toBe("");
  expect(create).toHaveBeenCalledOnce();
});

it("ignores an older watch snapshot after a newer action outcome", async () => {
  const running = { ...answeredConversation(), status: "running" as const };
  const client = assistantFixture(running);

  let publish = (value: typeof running | ReturnType<typeof emptyConversation>) => {
    void value;
  };

  vi.spyOn(client, "watch").mockImplementation(async (_id, signal, update) => {
    publish = update;
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
  });
  const { result } = renderHook(() => useMeritAiChat(client, true));
  await waitFor(() => expect(result.current.snapshot?.status).toBe("running"));
  const next = { ...offeredConversation(), revision: running.revision + 1 };
  act(() => publish(next));
  act(() => publish(running));
  expect(result.current.snapshot?.status).toBe("awaiting_approval");
});

it("clears saved material when the server withdraws access", async () => {
  const client = assistantFixture(answeredConversation());
  vi.spyOn(client, "evidence").mockRejectedValueOnce(new AssistantRequestError("not_found"));
  const { result } = renderHook(() => useMeritAiChat(client, true));
  await waitFor(() => expect(result.current.snapshot?.messages).toHaveLength(2));
  await act(() => result.current.cite("E1"));
  expect(result.current.snapshot).toBeNull();
});

it("preserves a different draft when a suggested or pending question finishes", async () => {
  const client = assistantFixture();

  let finish = () => {};

  const change = vi.spyOn(client, "change").mockImplementation(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return answeredConversation();
  });
  const { result } = renderHook(() => useMeritAiChat(client, true));
  await waitFor(() => expect(result.current.busy).toBe(false));
  act(() => result.current.setDraft("Unrelated question"));
  let submitted: Promise<void> | undefined;
  act(() => {
    submitted = result.current.send("Suggested question");
  });
  await waitFor(() => expect(change).toHaveBeenCalledOnce());
  await act(async () => {
    finish();
    await submitted;
  });
  expect(result.current.draft).toBe("Unrelated question");
  act(() => {
    submitted = result.current.send("Unrelated question");
  });
  await waitFor(() => expect(change).toHaveBeenCalledTimes(2));
  act(() => result.current.setDraft("Next question"));
  await act(async () => {
    finish();
    await submitted;
  });
  expect(result.current.draft).toBe("Next question");
});
