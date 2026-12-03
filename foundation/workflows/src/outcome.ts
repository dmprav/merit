import { raceTimeout, timedOut } from "./race-timeout.ts";

export type OutcomeWait = {
  /** How long a request waits for the first outcome. */
  timeoutMs: number;
  /** Initial pause between reads. */
  intervalMs: number;
  /** Pauses double up to this limit. Omit to keep a fixed interval. */
  maxIntervalMs?: number;
};

/** A request waits about five seconds for the first outcome of the work it started. */
export const defaultOutcomeWait: OutcomeWait = {
  timeoutMs: 5000,
  intervalMs: 100,
  maxIntervalMs: 500,
};

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Poll Postgres, not Temporal, for the first outcome of work a request started. `read`
 * returns `undefined` while the work is unfinished. The wait is bounded, reads included: when
 * the time is up, even in the middle of a slow or stuck read, the result is `undefined` and the
 * caller reports what it finds, such as `pending`.
 */
export const waitForOutcome = async <T>(
  read: () => Promise<T | undefined>,
  { timeoutMs, intervalMs, maxIntervalMs = intervalMs }: OutcomeWait = defaultOutcomeWait,
): Promise<T | undefined> => {
  const deadline = Date.now() + timeoutMs;
  let pauseMs = Math.min(intervalMs, maxIntervalMs);
  // A zero wait still asks to read what is there once.
  if (timeoutMs <= 0) {
    return read();
  }
  let value = await raceTimeout(read(), timeoutMs);
  for (;;) {
    if (value !== undefined && value !== timedOut) {
      return value;
    }
    if (value === timedOut || deadline - Date.now() <= 0) {
      return undefined;
    }
    await pause(Math.min(pauseMs, deadline - Date.now()));
    pauseMs = Math.min(pauseMs * 2, maxIntervalMs);
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return undefined;
    }
    value = await raceTimeout(read(), remaining);
  }
};
