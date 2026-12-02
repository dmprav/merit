import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import {
  answeredConversation,
  assistantFixture,
  type emptyConversation,
  offeredConversation,
} from "../../../../tests/assistant-fixture";
import { AssistantRequestError, type ConversationClient } from "../contracts";
import { conversationClient } from "../data/conversations";
import { useMeritAiChat } from "./use-merit-ai-chat";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
};

it("opens the chosen chat even when older history pages cannot load", async () => {
  const chat = answeredConversation();
  const summary = {
    id: chat.id,
    revision: 1,
    title: "Latest",
    status: chat.status,
    updatedAt: new Date().toISOString(),
  };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (typeof init.body !== "string") {
      throw new Error("Missing command");
    }
    const command = JSON.parse(init.body) as { action: string; after?: unknown };
    if (command.action === "resume") {
      return Response.json({ id: chat.id });
    }
    if (command.action === "open") {
      return Response.json(chat);
    }
    if (!command.after) {
      return Response.json({
        entries: [summary],
        next: { id: chat.id, updatedAt: summary.updatedAt },
      });
    }
    return Response.json({ status: "unavailable" }, { status: 503 });
  });
  try {
    const client = conversationClient("birch");
    const { result } = renderHook(() => useMeritAiChat(client, true));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.snapshot?.id).toBe(chat.id);
    await act(() => result.current.showHistory());
    expect(result.current.error?.status).toBe("unavailable");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps unsent questions with their chat across reopening and selection", async () => {
  const recent = answeredConversation();
  const older = { ...recent, id: "older-chat" };
  const client = assistantFixture(recent);
  vi.spyOn(client, "open").mockImplementation(async (id) => (id === older.id ? older : recent));
  const { result, rerender } = renderHook((open) => useMeritAiChat(client, open), {
    initialProps: true,
  });
  await waitFor(() => expect(result.current.snapshot?.id).toBe(recent.id));
  await act(() => result.current.select(older.id));
  act(() => result.current.setDraft("Explain the older application"));
  rerender(false);
  rerender(true);
  await waitFor(() => expect(result.current.snapshot?.id).toBe(recent.id));
  expect(result.current.draft).toBe("");
  act(() => result.current.setDraft("Explain the latest application"));
  await act(() => result.current.select(older.id));
  expect(result.current.draft).toBe("Explain the older application");

  act(() => result.current.fresh());
  expect(result.current.draft).toBe("");
  act(() => result.current.setDraft("A new question"));
  await act(() => result.current.select(recent.id));
  expect(result.current.draft).toBe("Explain the latest application");
  await act(() => result.current.send(result.current.draft));
  expect(result.current.draft).toBe("");
  act(() => result.current.fresh());
  expect(result.current.draft).toBe("A new question");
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

it("stops a running chat while a history read is pending", async () => {
  const running = { ...answeredConversation(), status: "running" as const };
  const client = assistantFixture(running);
  const { result } = renderHook(() => useMeritAiChat(client, true));
  await waitFor(() => expect(result.current.snapshot).toEqual(running));
  const history = deferred<Awaited<ReturnType<ConversationClient["list"]>>>();
  vi.spyOn(client, "list").mockReturnValueOnce(history.promise);
  act(() => {
    void result.current.showHistory();
  });
  await act(() => result.current.change({ action: "stop" }));
  await act(async () => history.resolve([]));
  expect(result.current.snapshot?.status).toBe("stopped");
  expect(result.current.history).toBeNull();
});

it("keeps the original conversation after Back cancels a pending history selection", async () => {
  const original = answeredConversation();
  const client = assistantFixture(original);
  const { result } = renderHook(() => useMeritAiChat(client, true));
  await waitFor(() => expect(result.current.snapshot).toEqual(original));
  await act(() => result.current.showHistory());
  const selection = deferred<typeof original>();
  vi.spyOn(client, "open").mockReturnValueOnce(selection.promise);
  act(() => {
    void result.current.select("another-chat");
  });
  act(() => result.current.closeHistory());
  await act(async () => selection.resolve({ ...original, id: "another-chat" }));
  expect(result.current.snapshot).toEqual(original);
  expect(result.current.history).toBeNull();
});

it.each(["completed", "forbidden", "stopped"] as const)(
  "preserves a %s outcome when a slower recovery returns a running snapshot",
  async (outcome) => {
    const running = { ...answeredConversation(), status: "running" as const };
    const stream = vi.fn<ConversationClient["watch"]>().mockResolvedValue(undefined);
    const client = assistantFixture(running, stream);
    const { result } = renderHook(() => useMeritAiChat(client, true));
    await waitFor(() => expect(result.current.snapshot).toEqual(running));
    const recovery = deferred<typeof running>();
    vi.spyOn(client, "open").mockReturnValueOnce(recovery.promise);
    const watch = deferred<void>();
    stream.mockReturnValueOnce(watch.promise);
    act(() => result.current.recover());
    await waitFor(() => expect(stream).toHaveBeenCalledTimes(2));
    if (outcome === "forbidden") {
      await act(async () => watch.reject(new AssistantRequestError("forbidden")));
    } else if (outcome === "stopped") {
      await act(() => result.current.change({ action: "stop" }));
    } else {
      const publish = stream.mock.lastCall![2];
      act(() => publish({ ...running, revision: running.revision + 1, status: "completed" }));
    }
    await act(async () => recovery.resolve(running));
    if (outcome === "forbidden") {
      expect(result.current.error?.status).toBe("forbidden");
      expect(result.current.snapshot).toBeNull();
    } else {
      expect(result.current.snapshot?.status).toBe(outcome);
    }
  },
);

it.each(["paused", "finishing"] as const)(
  "watches a follow-up on the same chat after its delivery watch is %s",
  async (phase) => {
    const stopped = {
      ...answeredConversation(),
      status: "stopped" as const,
      pendingDelivery: true as const,
    };
    const running = { ...stopped, revision: 4, status: "running" as const };
    const done = { ...answeredConversation(), revision: 5 };
    const delivery = deferred<void>();
    const stream = vi
      .fn<ConversationClient["watch"]>()
      .mockImplementationOnce(async (_id, _signal, publish) => {
        if (phase === "finishing") {
          await delivery.promise;
          publish({ ...answeredConversation(), status: "stopped", revision: 3 });
        }
      })
      .mockImplementationOnce(async (_id, _signal, publish) => publish(done));
    const client = assistantFixture(stopped, stream);
    vi.spyOn(client, "change").mockResolvedValueOnce(running);
    const { result } = renderHook(() => useMeritAiChat(client, true));
    await waitFor(() => expect(result.current.snapshot).toEqual(stopped));
    await act(() => result.current.send("What's next?"));
    await act(async () => delivery.resolve());
    expect(result.current.snapshot).toEqual(done);
  },
);

it.each(["not_found", "signed_out"] as const)(
  "clears watched material and respects the scope of %s during a different selection",
  async (status) => {
    const running = { ...answeredConversation(), status: "running" as const };
    const other = { ...answeredConversation(), id: "another-chat" };
    const watch = deferred<void>();
    const client = assistantFixture(running, () => watch.promise);
    const { result } = renderHook(() => useMeritAiChat(client, true));
    await waitFor(() => expect(result.current.snapshot).toEqual(running));
    await act(() => result.current.showHistory());
    const selection = deferred<typeof other>();
    vi.spyOn(client, "open").mockReturnValueOnce(selection.promise);
    act(() => {
      void result.current.select(other.id);
    });
    await act(async () => watch.reject(new AssistantRequestError(status)));
    expect(result.current.snapshot).toBeNull();
    await act(async () => selection.resolve(other));
    if (status === "signed_out") {
      expect(result.current.snapshot).toBeNull();
      expect(result.current.error?.status).toBe("signed_out");
    } else {
      expect(result.current.snapshot).toEqual(other);
      expect(result.current.error).toBeNull();
    }
  },
);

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
