import { AwsClient } from "aws4fetch";
import { z } from "zod";

import { isLoopbackHostname } from "@merit/http";
import {
  fileByteLength,
  fileObjectKey,
  type FileObjectMaintenance,
  type FileObjects,
} from "@merit/storage";

const settings = z.object({
  FILE_STORAGE_ENDPOINT: z.url({ protocol: /^https?$/u }),
  FILE_STORAGE_REGION: z.string().min(1),
  FILE_STORAGE_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/)
    .refine((name) => !name.includes("..")),
  FILE_STORAGE_ACCESS_KEY_ID: z.string().min(1),
  FILE_STORAGE_SECRET_ACCESS_KEY: z.string().min(1),
});

const lengthMismatch = "Stored file length does not match its metadata.";

const xmlEntities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

// One pass, so an encoded ampersand is not decoded again as another entity.
const decodeXml = (value: string) =>
  value.replaceAll(/&(?<name>amp|lt|gt|quot|apos);/gu, (_, name: string) => xmlEntities[name] ?? _);

/** Reads one ListObjectsV2 page. A truncated page without a continuation token is incomplete. */
export const readObjectList = (xml: string) => {
  const objects = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/gu)].flatMap((match) => {
    const block = match[1] ?? "";
    const key = block.match(/<Key>([^<]*)<\/Key>/u)?.[1];
    const modified = block.match(/<LastModified>([^<]*)<\/LastModified>/u)?.[1];
    const modifiedAt = modified ? new Date(modified) : null;
    if (!key || !modifiedAt || Number.isNaN(modifiedAt.getTime())) {
      return [];
    }
    return [{ key: decodeXml(key), modifiedAt }];
  });
  const truncated = /<IsTruncated>true<\/IsTruncated>/u.test(xml);
  const token = xml.match(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/u)?.[1];
  if (truncated && !token) {
    throw new Error("Object list page is truncated without a continuation token.");
  }
  return {
    objects,
    token: truncated && token ? decodeXml(token) : null,
  };
};

const readFileBody = async (response: Response, byteLength: number) => {
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  const reader = response.body?.getReader();
  if (reader) {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        if (chunk.value.byteLength > byteLength - offset) {
          await reader.cancel();
          throw new Error(lengthMismatch);
        }
        bytes.set(chunk.value, offset);
        offset += chunk.value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
  }
  if (offset !== byteLength) {
    throw new Error(lengthMismatch);
  }
  return bytes;
};

const signedRequest = async (
  env: NodeJS.ProcessEnv,
  pathname: string,
  init: RequestInit,
  accept: (status: number) => boolean = (status) => status >= 200 && status < 300,
  search?: string,
) => {
  const config = settings.safeParse(env);
  if (!config.success) {
    throw new Error("Private file storage is not configured.");
  }
  const {
    FILE_STORAGE_ENDPOINT,
    FILE_STORAGE_REGION,
    FILE_STORAGE_BUCKET,
    FILE_STORAGE_ACCESS_KEY_ID,
    FILE_STORAGE_SECRET_ACCESS_KEY,
  } = config.data;
  const base = new URL(FILE_STORAGE_ENDPOINT);
  if (base.protocol !== "https:" && !isLoopbackHostname(base.hostname)) {
    throw new Error("Private file storage requires HTTPS outside localhost.");
  }
  const client = new AwsClient({
    service: "s3",
    region: FILE_STORAGE_REGION,
    accessKeyId: FILE_STORAGE_ACCESS_KEY_ID,
    secretAccessKey: FILE_STORAGE_SECRET_ACCESS_KEY,
    retries: 0,
  });
  const path = base.pathname.replace(/\/$/u, "");
  base.pathname = pathname
    ? `${path}/${FILE_STORAGE_BUCKET}/${pathname}`
    : `${path}/${FILE_STORAGE_BUCKET}`;
  if (search) {
    base.search = search;
  }
  const response = await client.fetch(base, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!accept(response.status)) {
    await response.body?.cancel();
    throw new Error(`Private file storage ${init.method} failed (HTTP ${response.status}).`);
  }
  return response;
};

export const createFileObjects = (env: NodeJS.ProcessEnv): FileObjects & FileObjectMaintenance => {
  const request = (
    pathname: string,
    init: RequestInit,
    accept?: (status: number) => boolean,
    search?: string,
  ) => signedRequest(env, pathname, init, accept, search);

  const objectRequest = (key: string, init: RequestInit, accept?: (status: number) => boolean) => {
    fileObjectKey.parse(key);
    return request(key, init, accept);
  };

  return {
    async put(key, bytes, sha256) {
      await objectRequest(key, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "If-None-Match": "*",
          "x-amz-content-sha256": sha256,
        },
        body: bytes,
      });
    },
    async delete(key) {
      const response = await objectRequest(
        key,
        { method: "DELETE" },
        (status) => (status >= 200 && status < 300) || status === 404,
      );
      await response.body?.cancel();
    },
    async *list() {
      let token: string | null = null;
      do {
        const query = new URLSearchParams({
          "list-type": "2",
          prefix: "files/",
          "max-keys": "1000",
        });
        if (token) {
          query.set("continuation-token", token);
        }
        const response = await request("", { method: "GET" }, undefined, query.toString());
        const page = readObjectList(await response.text());
        yield* page.objects;
        token = page.token;
      } while (token);
    },
    async get(key, byteLength) {
      fileByteLength.parse(byteLength);
      const response = await objectRequest(key, {
        method: "GET",
        headers: { "Accept-Encoding": "identity" },
      });
      const encoding = response.headers.get("content-encoding");
      if (encoding !== null && encoding.toLowerCase() !== "identity") {
        await response.body?.cancel();
        throw new Error("Unexpected content encoding for stored file.");
      }
      if (response.headers.get("content-length") !== String(byteLength)) {
        await response.body?.cancel();
        throw new Error(lengthMismatch);
      }
      return readFileBody(response, byteLength);
    },
  };
};
