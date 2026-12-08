import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";

import { assert, expect, it, onTestFinished } from "vite-plus/test";

import { sha256HexSync } from "@merit/crypto/node";
import { createFileStorage } from "@merit/storage";

import { createFileObjects } from "../src/server/file-objects.server";
import { localFileStorage as local, deleteLocalTestFile } from "./local-file-storage";

const endpoint = local.FILE_STORAGE_ENDPOINT;
const bucket = local.FILE_STORAGE_BUCKET;

it("creates a private object that can be read through its reference and rejects overwrites", async () => {
  const objects = createFileObjects(local);
  const storage = createFileStorage(objects);
  const bytes = Uint8Array.of(0, 13, 255, 0, 128, 10);
  const saved = await storage.writeFile(bytes);
  const url = `${endpoint}/${bucket}/${saved.objectKey}`;
  onTestFinished(async () => {
    expect(await deleteLocalTestFile(saved.objectKey)).toBe(true);
  });
  expect((await fetch(url)).status).toBe(403);
  const changed = Uint8Array.of(1);
  await expect(objects.put(saved.objectKey, changed, sha256HexSync(changed))).rejects.toThrow(
    "412",
  );
  expect(await storage.readFile(saved)).toEqual(bytes);
});

it("downloads the original representation and rejects forced HTTP compression", async () => {
  const key = `files/${randomUUID()}`;
  const forcedKey = `files/${randomUUID()}`;
  const bytes = Buffer.from("grant evidence ".repeat(120));
  await using proxy = createServer((request, response) => {
    const negotiateGzip = request.headers["accept-encoding"] !== "identity";
    const body = negotiateGzip ? gzipSync(bytes) : bytes;
    // The forced response labels raw bytes as gzip. Buffering it would trigger a decoding error.
    if (negotiateGzip || request.url?.endsWith(forcedKey)) {
      response.setHeader("Content-Encoding", "gzip");
    }
    response.setHeader("Content-Length", body.byteLength);
    response.end(body);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const address = proxy.address();
  assert(address && typeof address !== "string");
  const objects = createFileObjects({
    ...local,
    FILE_STORAGE_ENDPOINT: `http://127.0.0.1:${address.port}`,
  });
  expect(await objects.get(key, bytes.byteLength)).toEqual(new Uint8Array(bytes));
  await expect(objects.get(forcedKey, bytes.byteLength)).rejects.toThrow("content encoding");
});

it("rejects a storage redirect without contacting its target", async () => {
  let targetRequests = 0;
  await using target = createServer((_request, response) => {
    targetRequests += 1;
    response.setHeader("Content-Length", "0");
    response.end();
  });
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  const targetAddress = target.address();
  assert(targetAddress && typeof targetAddress !== "string");

  let storageRequests = 0;
  await using storage = createServer((_request, response) => {
    storageRequests += 1;
    response.writeHead(302, { Location: `http://127.0.0.1:${targetAddress.port}` });
    response.end();
  });
  storage.listen(0, "127.0.0.1");
  await once(storage, "listening");
  const storageAddress = storage.address();
  assert(storageAddress && typeof storageAddress !== "string");
  const objects = createFileObjects({
    ...local,
    FILE_STORAGE_ENDPOINT: `http://127.0.0.1:${storageAddress.port}`,
  });

  await expect(objects.get(`files/${randomUUID()}`, 0)).rejects.toHaveProperty(
    "cause.message",
    expect.stringMatching(/\bredirect\b/iu),
  );
  expect(storageRequests).toBe(1);
  expect(targetRequests).toBe(0);
});
