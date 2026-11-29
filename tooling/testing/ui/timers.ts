import { act } from "@testing-library/react";
import { vi } from "vite-plus/test";

/** Advances fake timers until a UI query or assertion succeeds. */
export const waitForWithTimers = <T>(check: () => T): Promise<T> =>
  vi.waitFor(
    async () => {
      await act(async () => {
        await vi.advanceTimersToNextTimerAsync();
      });
      return check();
    },
    { interval: 0 },
  );
