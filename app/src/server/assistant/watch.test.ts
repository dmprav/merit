import { setTimeout as delay } from "node:timers/promises";

import { assert, expect, it, vi } from "vite-plus/test";

import { providerAdmissionLimits } from "@merit/organizations/domain";
import * as telemetry from "@merit/telemetry";

import { createAssistantWatch } from "./watch.server";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => {}) }));

const watch = (
  open: () => Promise<{ revision: number; status: string } | null>,
  poll: () => Promise<{ revision: number; status: string } | null> = async () => null,
) => createAssistantWatch()({ open, poll }, new AbortController().signal);

const running = { revision: 1, status: "running" };
const settled = { revision: 3, status: "awaiting_approval" };

const event = (snapshot: typeof running) =>
  `event: conversation\ndata: ${JSON.stringify(snapshot)}\n\n`;

it("publishes an already settled conversation once and closes the stream", async () => {
  const open = vi.fn(async () => settled);
  const response = await watch(open);
  expect(response.headers.get("Content-Type")).toBe("text/event-stream");
  expect(await response.text()).toBe(event(settled));
  expect(open).toHaveBeenCalledTimes(1);
});

it("publishes each changed revision once until the conversation settles", async () => {
  const next = { ...running, revision: 2 };
  const open = vi
    .fn()
    .mockResolvedValueOnce(running)
    .mockResolvedValueOnce(next)
    .mockResolvedValue(settled);
  const poll = vi
    .fn()
    .mockResolvedValueOnce(running)
    .mockResolvedValueOnce(next)
    .mockResolvedValue(settled);
  expect(await (await watch(open, poll)).text()).toBe(
    event(running) + event(next) + event(settled),
  );
  // The unchanged revision is only a poll. The full snapshot is opened when it changes.
  expect(poll).toHaveBeenCalledTimes(3);
  expect(open).toHaveBeenCalledTimes(3);
});

it("publishes the later receipt while the conversation remains stopped", async () => {
  const waiting = { revision: 1, status: "stopped", pendingDelivery: true };
  const sent = { revision: 2, status: "stopped" };
  const open = vi.fn().mockResolvedValueOnce(waiting).mockResolvedValue(sent);
  const poll = vi.fn().mockResolvedValueOnce(waiting).mockResolvedValue(sent);
  expect(await (await watch(open, poll)).text()).toBe(event(waiting) + event(sent));
});

it("ends a delivery-only watch after one lifetime without an automatic reconnect", async () => {
  const waiting = { revision: 1, status: "completed", pendingDelivery: true };
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  vi.mocked(delay).mockImplementationOnce(async () => {
    clock.mockReturnValue(1000 + providerAdmissionLimits.watchLifetimeMs);
  });
  try {
    expect(await (await watch(async () => waiting)).text()).toBe(
      event(waiting) + "event: paused\ndata: {}\n\n",
    );
  } finally {
    clock.mockRestore();
  }
});

it("counts overlapping readers per Assistant host and reports one summary per watch", async () => {
  using observed = vi.spyOn(telemetry, "setSpanAttributes");
  const abort = new AbortController();
  const watchAssistant = createAssistantWatch();
  const first = await watchAssistant(
    { open: async () => running, poll: async () => running },
    abort.signal,
  );
  const poll = vi.fn().mockResolvedValueOnce(running).mockResolvedValueOnce(settled);
  const open = vi.fn().mockResolvedValueOnce(running).mockResolvedValueOnce(settled);
  await (await watchAssistant({ open, poll }, new AbortController().signal)).text();
  expect(observed.mock.calls.map(([, attributes]) => attributes)).toEqual([
    {
      "merit.watch.active_at_open": 2,
      "merit.watch.active_at_close": 1,
      "merit.watch.unchanged_polls": 1,
    },
  ]);

  await (await watch(async () => settled)).text();
  expect(observed).toHaveBeenLastCalledWith(expect.anything(), {
    "merit.watch.active_at_open": 1,
    "merit.watch.active_at_close": 0,
    "merit.watch.unchanged_polls": 0,
  });

  abort.abort();
  await first.body?.cancel();
  expect(observed).toHaveBeenLastCalledWith(expect.anything(), {
    "merit.watch.active_at_open": 1,
    "merit.watch.active_at_close": 0,
    "merit.watch.unchanged_polls": 0,
  });
  expect(observed).toHaveBeenCalledTimes(3);
});

it("returns not found when the conversation is initially unavailable", async () => {
  const response = await watch(async () => null);
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ status: "not_found" });
});

it.each(["access lost", "read failed"])(
  "closes the stream with unavailable after %s",
  async (reason) => {
    const open = vi.fn().mockResolvedValueOnce(running);
    const poll = vi.fn();
    if (reason === "access lost") {
      poll.mockResolvedValue(null);
    } else {
      poll.mockRejectedValue(new Error("Cannot read chat"));
    }
    expect(await (await watch(open, poll)).text()).toBe(
      event(running) + "event: unavailable\ndata: {}\n\n",
    );
    expect(open).toHaveBeenCalledTimes(1);
    expect(poll).toHaveBeenCalledTimes(1);
  },
);

it("asks the client to reconnect ten minutes after the stream opened", async () => {
  const start = 1_000;
  vi.spyOn(Date, "now").mockReturnValue(start);
  vi.mocked(delay).mockImplementationOnce(async () => {
    vi.spyOn(Date, "now").mockReturnValue(start + providerAdmissionLimits.watchLifetimeMs);
  });
  const open = vi.fn(async () => running);
  const poll = vi.fn(async () => running);
  expect(await (await watch(open, poll)).text()).toBe(
    event(running) + "event: reconnect\ndata: {}\n\n",
  );
  expect(open).toHaveBeenCalledTimes(1);
  expect(poll).not.toHaveBeenCalled();
  vi.mocked(Date.now).mockRestore();
});

it("cancels a reader's pending poll without opening the conversation again", async () => {
  const timers = await vi.importActual<{ setTimeout: typeof delay }>("node:timers/promises");
  const polling = new Promise<AbortSignal>((resolve) => {
    vi.mocked(delay).mockImplementationOnce((milliseconds, value, options) => {
      assert.isDefined(options?.signal);
      resolve(options.signal);
      return timers.setTimeout(milliseconds, value, options);
    });
  });
  const open = vi.fn().mockResolvedValueOnce(running).mockResolvedValue(settled);
  const response = await watch(open);
  const reader = response.body?.getReader();
  assert.isDefined(reader);
  expect(new TextDecoder().decode((await reader.read()).value)).toBe(event(running));
  const signal = await polling;
  await reader.cancel();
  expect(signal.aborted).toBe(true);
  expect(await reader.read()).toEqual({ done: true, value: undefined });
  expect(open).toHaveBeenCalledTimes(1);
});
