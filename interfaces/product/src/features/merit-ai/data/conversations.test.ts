import { afterEach, expect, it, vi } from "vite-plus/test";

import { answeredConversation } from "../../../../tests/assistant-fixture";
import { AssistantRequestError } from "../contracts";
import { conversationClient } from "./conversations";

afterEach(() => vi.unstubAllGlobals());

it("reads complete snapshots from fragmented SSE and handles the server's reconnect event", async () => {
  const final = answeredConversation();
  const partial = { ...final, status: "running" };

  const frame = (name: string, data: unknown) =>
    `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

  const stream = (data: string) =>
    new Response(
      new ReadableStream({
        start(c) {
          const bytes = new TextEncoder().encode(data);
          c.enqueue(bytes.slice(0, 49));
          c.enqueue(bytes.slice(49));
          c.close();
        },
      }),
    );

  const fetch = vi
    .fn()
    .mockResolvedValueOnce(stream(frame("conversation", partial) + frame("reconnect", {})))
    .mockResolvedValueOnce(stream(frame("conversation", final)));
  vi.stubGlobal("fetch", fetch);
  const publish = vi.fn<(snapshot: typeof final) => void>();
  await conversationClient("alder").watch(final.id, new AbortController().signal, publish);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(publish.mock.calls.map(([snapshot]) => snapshot.status)).toEqual(["running", "completed"]);
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/assistant/alder");
});

it.each(["receipt", "paused"] as const)("observes a stopped delivery until %s", async (ending) => {
  const snapshot = { ...answeredConversation(), status: "stopped" as const };
  const waiting = { ...snapshot, pendingDelivery: true as const };

  const frame = (data: unknown) => `event: conversation\ndata: ${JSON.stringify(data)}\n\n`;

  const last = ending === "receipt" ? frame(snapshot) : "event: paused\ndata: {}\n\n";
  const fetch = vi.fn(async () => new Response(frame(waiting) + last));
  vi.stubGlobal("fetch", fetch);
  const observed: unknown[] = [];
  await conversationClient("alder").watch(snapshot.id, new AbortController().signal, (value) => {
    observed.push(value);
  });
  expect(observed).toEqual(ending === "receipt" ? [waiting, snapshot] : [waiting]);
  expect(fetch).toHaveBeenCalledOnce();
});

it("rejects instead of resolving when the server reports the conversation unavailable", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("event: unavailable\ndata: {}\n\n")),
  );
  const watching = conversationClient("alder").watch("id", new AbortController().signal, vi.fn());
  await expect(watching).rejects.toBeInstanceOf(AssistantRequestError);
  // The dropped-stream exit also rejects, with "unavailable"; the event must not read as that.
  await expect(watching).rejects.not.toMatchObject({ status: "unavailable" });
});

it("rejects as unavailable when a running watch stream closes without a reconnect", async () => {
  const running = { ...answeredConversation(), status: "running" as const };
  const controller = new AbortController();
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      // Without the rejection the client would re-watch forever; stop it after a few tries.
      if (++calls >= 3) {
        controller.abort();
      }
      return new Response(`event: conversation\ndata: ${JSON.stringify(running)}\n\n`);
    }),
  );
  await expect(
    conversationClient("alder").watch(running.id, controller.signal, vi.fn()),
  ).rejects.toMatchObject({ status: "unavailable" });
});

it("retains the retry time reported by a blocked command", async () => {
  const retryAt = "2026-12-03T08:30:00Z";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ status: "rate_limited", reason: "budget", retryAt }, { status: 429 }),
    ),
  );
  await expect(
    conversationClient("alder").change("id", { action: "start", message: "Hi" }),
  ).rejects.toMatchObject({ status: "rate_limited", retryAt });
});
