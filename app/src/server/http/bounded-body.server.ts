import { Buffer } from "node:buffer";

type BodyRead = { status: "ok"; body: Buffer } | { status: "aborted" } | { status: "too_large" };

/** Read failures propagate to the caller. */
export const readBoundedBody = async (
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<BodyRead> => {
  const reader = body.getReader();

  const cancel = () => {
    void reader.cancel().catch(() => {});
  };

  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) {
    cancel();
  }
  let bytes = Buffer.alloc(0);
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (signal?.aborted) {
        return { status: "aborted" };
      }
      if (chunk.done) {
        return { status: "ok", body: bytes.subarray(0, size) };
      }
      const nextSize = size + chunk.value.byteLength;
      if (nextSize > maxBytes) {
        cancel();
        return { status: "too_large" };
      }
      // A stream of small chunks must also fit the memory budget.
      if (nextSize > bytes.length) {
        const capacity = Math.min(maxBytes, Math.max(nextSize, bytes.length * 2, 4096));
        const grown = Buffer.alloc(capacity);
        bytes.copy(grown, 0, 0, size);
        bytes = grown;
      }
      bytes.set(chunk.value, size);
      size = nextSize;
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
};
