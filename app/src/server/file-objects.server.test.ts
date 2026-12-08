import { randomUUID } from "node:crypto";

import { AwsClient } from "aws4fetch";
import { expect, it, vi } from "vite-plus/test";

import { sha256HexSync } from "@merit/crypto/node";
import { createFileStorage } from "@merit/storage";

import { localFileStorage as local } from "../../tests/local-file-storage";
import { createFileObjects, readObjectList } from "./file-objects.server";

it("rejects an invalid key before uploading to storage", async () => {
  using fetch = vi.spyOn(AwsClient.prototype, "fetch").mockResolvedValue(new Response());
  const objects = createFileObjects(local);
  const bytes = new Uint8Array();
  const sha256 = sha256HexSync(bytes);
  await expect(objects.put("files/invalid", bytes, sha256)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects an invalid key before downloading from storage", async () => {
  using fetch = vi.spyOn(AwsClient.prototype, "fetch").mockResolvedValue(new Response());
  const objects = createFileObjects(local);
  await expect(objects.get("files/invalid", 0)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects an oversized read length before downloading from storage", async () => {
  using fetch = vi.spyOn(AwsClient.prototype, "fetch").mockResolvedValue(new Response());
  const objects = createFileObjects(local);
  await expect(objects.get(`files/${randomUUID()}`, 25 * 1024 * 1024 + 1)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects a bucket containing adjacent periods before requesting storage", async () => {
  using fetch = vi.spyOn(AwsClient.prototype, "fetch").mockResolvedValue(new Response());
  const objects = createFileObjects({ ...local, FILE_STORAGE_BUCKET: "merit..files" });
  await expect(objects.get(`files/${randomUUID()}`, 0)).rejects.toThrow("not configured");
  expect(fetch).not.toHaveBeenCalled();
});

it("requires HTTPS before requesting a non-loopback storage endpoint", async () => {
  using fetch = vi.spyOn(AwsClient.prototype, "fetch").mockResolvedValue(new Response());
  const objects = createFileObjects({
    ...local,
    FILE_STORAGE_ENDPOINT: "http://storage.example.test",
  });

  await expect(objects.get(`files/${randomUUID()}`, 0)).rejects.toThrow(
    "Private file storage requires HTTPS outside localhost.",
  );
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["127.0.0.1", "localhost", "[::1]"])(
  "allows HTTP for the loopback storage endpoint %s",
  async (host) => {
    using fetch = vi
      .spyOn(AwsClient.prototype, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    const endpoint = `http://${host}:8333`;
    const objects = createFileObjects({ ...local, FILE_STORAGE_ENDPOINT: endpoint });

    await objects.delete(`files/${randomUUID()}`);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: endpoint }),
      expect.objectContaining({ method: "DELETE", redirect: "error" }),
    );
  },
);

it("uploads opaque bytes with an explicit binary content type", async () => {
  using fetch = vi.spyOn(AwsClient.prototype, "fetch").mockResolvedValue(new Response());
  await createFileStorage(createFileObjects(local)).writeFile(Uint8Array.of(1));
  const init = fetch.mock.calls[0]?.[1];
  expect(new Headers(init?.headers).get("content-type")).toBe("application/octet-stream");
});

it("cancels an oversized stream as soon as its bytes exceed the reference", async () => {
  const cancel = vi.fn();
  let chunks = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        chunks += 1;
        if (chunks <= 2) {
          controller.enqueue(Uint8Array.of(chunks));
        } else {
          controller.close();
        }
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  using fetch = vi.spyOn(AwsClient.prototype, "fetch");
  fetch.mockResolvedValue(new Response(stream, { headers: { "Content-Length": "1" } }));
  await expect(createFileObjects(local).get(`files/${randomUUID()}`, 1)).rejects.toThrow("length");
  expect(cancel).toHaveBeenCalledOnce();
  expect(chunks).toBe(2);
});

it("reads a truncated object list and keeps keys that contain escaped characters", () => {
  const page = readObjectList(`<?xml version="1.0"?>
    <ListBucketResult>
      <IsTruncated>true</IsTruncated>
      <Contents>
        <Key>files/11111111-1111-4111-8111-111111111111</Key>
        <LastModified>2026-11-01T00:00:00.000Z</LastModified>
      </Contents>
      <Contents><Key>notes/a &amp; b</Key></Contents>
      <NextContinuationToken>next &amp;lt; &amp; page</NextContinuationToken>
    </ListBucketResult>`);
  expect(page.token).toBe("next &lt; & page");
  expect(page.objects).toEqual([
    {
      key: "files/11111111-1111-4111-8111-111111111111",
      modifiedAt: new Date("2026-11-01T00:00:00.000Z"),
    },
  ]);
  expect(
    readObjectList("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>"),
  ).toEqual({
    objects: [],
    token: null,
  });
  expect(() =>
    readObjectList("<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>"),
  ).toThrow("continuation token");
});

it("lists only managed file objects across storage pages", async () => {
  using fetch = vi.spyOn(AwsClient.prototype, "fetch");
  fetch.mockResolvedValueOnce(
    new Response(
      "<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>next</NextContinuationToken></ListBucketResult>",
    ),
  );
  fetch.mockResolvedValueOnce(new Response("<ListBucketResult />"));
  const listing = createFileObjects(local).list()[Symbol.asyncIterator]();
  await expect(listing.next()).resolves.toEqual({ done: true, value: undefined });

  const queries = fetch.mock.calls.map(([url]) => (url instanceof URL ? url.searchParams : null));
  expect(queries.map((params) => params?.get("prefix"))).toEqual(["files/", "files/"]);
  expect(queries.map((params) => params?.get("continuation-token"))).toEqual([null, "next"]);
});

it("keeps one signer and bucket per adapter while isolating request URLs", async () => {
  using fetch = vi.spyOn(AwsClient.prototype, "fetch");
  fetch.mockResolvedValueOnce(new Response("<ListBucketResult />"));
  fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
  const env = { ...local };
  const objects = createFileObjects(env);
  const key = "files/11111111-1111-4111-8111-111111111111";

  await objects.list()[Symbol.asyncIterator]().next();
  env.FILE_STORAGE_BUCKET = "another-bucket";
  await objects.delete(key);

  const [listUrl, deleteUrl] = fetch.mock.calls.map(([url]) => (url instanceof URL ? url : null));
  expect(listUrl?.pathname).toBe(`/${local.FILE_STORAGE_BUCKET}`);
  expect(listUrl?.searchParams.get("list-type")).toBe("2");
  expect(deleteUrl?.pathname).toBe(`/${local.FILE_STORAGE_BUCKET}/${key}`);
  expect(deleteUrl?.search).toBe("");
  expect(fetch.mock.contexts[1]).toBe(fetch.mock.contexts[0]);
});

it("rejects an early end of stream even when the length header matches", async () => {
  using fetch = vi.spyOn(AwsClient.prototype, "fetch");
  fetch.mockResolvedValue(new Response(Uint8Array.of(1), { headers: { "Content-Length": "2" } }));
  await expect(createFileObjects(local).get(`files/${randomUUID()}`, 2)).rejects.toThrow("length");
});
