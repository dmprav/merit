import { act } from "@testing-library/react";
import { vi } from "vite-plus/test";

import { componentTestTimeout } from "../component-tests";

const timerStep = 250;

/** Advances fake timers until a UI query or assertion succeeds. */
export const waitForWithTimers = async <T>(check: () => T): Promise<T> => {
  await act(() => Promise.resolve());

  // Batch incidental timers and bound the work by fake time, so slow DOM queries can finish.
  for (let advanced = 0; ; advanced += timerStep) {
    try {
      return await check();
    } catch (error) {
      if (advanced >= componentTestTimeout || vi.getTimerCount() === 0) {
        throw error;
      }
    }

    await act(async () => {
      await vi.advanceTimersByTimeAsync(timerStep);
    });
  }
};
