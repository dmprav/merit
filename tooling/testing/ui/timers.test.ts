import { setTimeout as delay } from "node:timers/promises";

import { afterEach, expect, it, vi } from "vite-plus/test";

import { waitForWithTimers } from "./timers";

afterEach(() => vi.useRealTimers());

it("keeps advancing retry timers after a slow check and batches unrelated ticks", async () => {
  vi.useFakeTimers();
  let result: string | undefined;
  setInterval(() => {}, 10);
  setTimeout(() => {
    setTimeout(() => {
      result = "ready";
    }, 3000);
  }, 1000);

  const check = vi.fn(async () => {
    expect(result).toBe("ready");
    return result;
  });
  // Simulate a check taking longer than Vitest's default wall-clock wait.
  check.mockImplementationOnce(async () => {
    await delay(1100);
    expect(result).toBe("ready");
    return result;
  });

  await expect(waitForWithTimers(check)).resolves.toBe("ready");
  expect(check.mock.calls.length).toBeLessThan(25);
});

it("flushes microtasks and checks before advancing a pending timer", async () => {
  vi.useFakeTimers();
  const pending = vi.fn();
  setTimeout(pending, 1000);
  let result: string | undefined;
  void Promise.resolve().then(() => {
    result = "ready";
  });

  const check = vi.fn(() => {
    expect(result).toBe("ready");
    return result;
  });
  await expect(waitForWithTimers(check)).resolves.toBe("ready");
  expect(check).toHaveBeenCalledOnce();
  expect(pending).not.toHaveBeenCalled();
});

it("rejects with the last assertion error when the timer queue empties", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const initialError = new Error("Still loading");
  const finalError = new Error("No recovery dialog after refresh");
  let error = initialError;
  setTimeout(() => {
    error = finalError;
  }, 1000);
  const check = vi.fn(() => {
    throw error;
  });

  await expect(waitForWithTimers(check)).rejects.toBe(finalError);
  expect(check.mock.calls.length).toBeLessThan(10);
});

it("rejects with the assertion error even if a recurring timer keeps the queue busy", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
  const error = new Error("Condition never succeeded");
  const tick = vi.fn(() => setTimeout(tick, 10));
  setTimeout(tick, 10);
  const check = vi.fn(() => {
    throw error;
  });

  await expect(waitForWithTimers(check)).rejects.toBe(error);
  expect(tick.mock.calls.length).toBeGreaterThan(check.mock.calls.length);
  expect(check.mock.calls.length).toBeLessThan(100);
});
