export const timedOut = Symbol("timed out");

/** Bound the caller's wait. The work can still settle after the timeout. */
export const raceTimeout = async <T>(
  work: Promise<T>,
  ms: number,
): Promise<T | typeof timedOut> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof timedOut>((resolve) => {
    timer = setTimeout(() => resolve(timedOut), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
};
