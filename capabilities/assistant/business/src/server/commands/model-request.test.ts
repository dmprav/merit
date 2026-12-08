import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { watchModelRequest } from "./model-request";

it("aborts if a database check stalls without starting overlapping checks", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const current = vi.fn(() => new Promise<boolean>(() => {}));
  const request = watchModelRequest(current);
  request.start();
  await vi.advanceTimersToNextTimerAsync();
  expect(request.signal.aborted).toBe(false);
  await vi.advanceTimersToNextTimerAsync();
  expect(request.signal.aborted).toBe(true);
  expect(current).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps a confirmed request active and aborts when authority cannot be read", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const current = vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("offline"));
  const request = watchModelRequest(current);
  request.start();
  await vi.advanceTimersToNextTimerAsync();
  expect(request.signal.aborted).toBe(false);
  await vi.advanceTimersToNextTimerAsync();
  expect(request.signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
