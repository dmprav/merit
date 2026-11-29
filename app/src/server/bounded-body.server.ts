import { Buffer } from "node:buffer";

/** Returns null when the stream exceeds maxBytes. Read failures propagate to the caller. */
export const readBoundedBody = async (body: ReadableStream<Uint8Array>, maxBytes: number) => {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        return Buffer.concat(chunks, size);
      }
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      if (chunk.value.byteLength > 0) {
        chunks.push(chunk.value);
      }
    }
  } finally {
    reader.releaseLock();
  }
};
