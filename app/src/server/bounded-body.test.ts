import { expect, it, vi } from "vite-plus/test";

import { readBoundedBody } from "./bounded-body.server";

it("returns every byte up to and including the limit", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Uint8Array.of(1, 2));
      controller.enqueue(Uint8Array.of(3));
      controller.close();
    },
  });

  expect(await readBoundedBody(body, 3)).toEqual(Buffer.from([1, 2, 3]));
  expect(body.locked).toBe(false);
});

it("cancels the stream when a later chunk crosses the limit", async () => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Uint8Array.of(1, 2));
      controller.enqueue(Uint8Array.of(3));
    },
    cancel,
  });

  expect(await readBoundedBody(body, 2)).toBeNull();
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});

it("propagates a failed read and releases the reader", async () => {
  const error = new Error("connection closed");
  const body = new ReadableStream<Uint8Array>({ start: (controller) => controller.error(error) });

  await expect(readBoundedBody(body, 3)).rejects.toBe(error);
  expect(body.locked).toBe(false);
});
