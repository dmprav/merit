const checkIntervalMs = 3000;

/** Recheck the committed claim while inference is in flight, including when no reader is attached. */
export const watchModelRequest = (
  isCurrent: () => Promise<boolean>,
  cancellation?: AbortSignal,
) => {
  const controller = new AbortController();
  const signal = cancellation
    ? AbortSignal.any([controller.signal, cancellation])
    : controller.signal;
  let checking = false;

  const check = async () => {
    // A check still outstanding at the next tick has missed its deadline.
    if (checking) {
      controller.abort();
      return;
    }
    checking = true;
    try {
      if (!(await isCurrent())) {
        controller.abort();
      }
    } catch {
      controller.abort();
    } finally {
      checking = false;
    }
  };

  let timer: ReturnType<typeof setInterval> | undefined;

  const close = () => {
    clearInterval(timer);
    signal.removeEventListener("abort", close);
  };

  const start = () => {
    if (!signal.aborted) {
      timer = setInterval(() => void check(), checkIntervalMs);
      signal.addEventListener("abort", close, { once: true });
    }
  };

  return { signal, authority: controller.signal, start, close };
};
