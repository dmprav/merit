import { afterEach, assert, expect, it, vi } from "vite-plus/test";

import type * as ServerTelemetry from "@merit/telemetry/server";
import type * as Workflows from "@merit/workflows";

import { startWorker } from "./main";

const { runWorker, closeRuntime, flushTelemetry } = vi.hoisted(() => ({
  runWorker: vi.fn<() => Promise<void>>(),
  closeRuntime: vi.fn<() => Promise<void>>(),
  flushTelemetry: vi.fn<() => Promise<void>>(),
}));

vi.mock("@merit/workflows", async (original) => ({
  ...(await original<typeof Workflows>()),
  runWorker,
}));
vi.mock("@merit/telemetry/server", async (original) => ({
  ...(await original<typeof ServerTelemetry>()),
  ensureServerTelemetry: vi.fn(),
  shutdownServerTelemetry: flushTelemetry,
}));
vi.mock("./runtime.ts", () => ({
  createWorkerRuntime: () => ({ queues: {}, close: closeRuntime }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it.each([
  { blocked: "database", failed: true },
  { blocked: "telemetry", failed: false },
  { blocked: "neither", failed: false },
  { blocked: "database", failed: true, elapsed: 193_000 },
])(
  "preserves the exit status with $blocked blocked during cleanup, elapsed $elapsed",
  async ({ blocked, failed, elapsed = 0 }) => {
    vi.useFakeTimers();
    using exit = vi.spyOn(process, "exit").mockImplementation(vi.fn<() => never>());
    using signals = vi.spyOn(process, "on");

    let release!: () => void;
    const checkout = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const closing = new Promise<void>((resolve) => {
      started = resolve;
    });
    closeRuntime.mockImplementation(async () => {
      started();
      if (blocked !== "telemetry") {
        await checkout;
      }
    });
    flushTelemetry.mockImplementation(async () => {
      if (blocked === "telemetry") {
        await checkout;
      }
    });
    runWorker.mockImplementationOnce(async () => {
      if (elapsed) {
        const terminate = signals.mock.calls.find(([name]) => name === "SIGTERM")?.[1];
        assert(terminate);
        terminate();
        await vi.advanceTimersByTimeAsync(elapsed);
      }
      if (failed) {
        throw new Error("worker stopped");
      }
    });
    const entry = startWorker({});
    try {
      await closing;
      if (blocked === "neither") {
        await vi.advanceTimersByTimeAsync(2_000);
        expect(exit).not.toHaveBeenCalled();
        release();
        await entry;
        expect(exit).toHaveBeenCalledExactlyOnceWith(0);
      } else {
        const remaining = elapsed ? 195_000 - elapsed : 5_000;
        await vi.advanceTimersByTimeAsync(remaining - 1);
        expect(exit).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(exit).toHaveBeenCalledExactlyOnceWith(failed ? 1 : 0);
      }
      expect(closeRuntime).toHaveBeenCalledOnce();
      expect(flushTelemetry).toHaveBeenCalledOnce();
    } finally {
      release();
      await entry;
      for (const [name, handler] of signals.mock.calls) {
        if (name === "SIGINT" || name === "SIGTERM") {
          process.off(name, handler);
        }
      }
    }
  },
);
