import { z } from "zod";

import { applicationPdfSchema, intakeLimits } from "@merit/applications/domain";
import type { Identity } from "@merit/auth";
import { publicIdSchema } from "@merit/db/identifiers";
import { workspaceSlugSchema } from "@merit/organizations/api";
import type { FileReference } from "@merit/storage";

import { readBoundedBody } from "../http/bounded-body.server";
import type { createPdfRepository } from "../services.server";
import { readDemoPdf } from "./samples.server";
import { inspectSubmittedPdf } from "./validate.server";

type Repository = ReturnType<typeof createPdfRepository>;

type Storage = {
  prepareFile: (bytes: Uint8Array) => FileReference;
  putFile: (reference: FileReference, bytes: Uint8Array) => Promise<void>;
  deleteFile: (objectKey: string) => Promise<void>;
  readFile: (reference: FileReference) => Promise<Uint8Array<ArrayBuffer>>;
};

type Actor = Extract<Identity, { status: "authenticated" }>["actor"];

const privateHeaders = { "Cache-Control": "private, no-store" };

const fail = (status: number) => new Response(null, { status, headers: privateHeaders });

const caseTarget = z.strictObject({ applicationId: publicIdSchema });
const uploadTarget = z.union([caseTarget, z.strictObject({ roundId: publicIdSchema })]);
const readTarget = z.union([
  caseTarget.extend({ id: z.uuid() }),
  z.strictObject({ assignmentId: z.uuid(), id: z.uuid() }),
]);

const savedPdf = (saved: Awaited<ReturnType<Repository["register"]>>) => {
  if (saved.status === "capped") {
    return fail(429);
  }
  return saved.status === "saved"
    ? Response.json(saved.pdf, { status: 201, headers: privateHeaders })
    : fail(404);
};

const createUploadStore = (storage: Storage) => {
  let activeUploads = 0;

  return async (
    request: Request,
    filename: string | null,
    actor: Actor,
    target: { workspaceSlug: string } & ({ applicationId: string } | { roundId: string }),
    repo: Repository,
  ) => {
    const name = applicationPdfSchema.shape.filename.safeParse(filename);
    if (
      !name.success ||
      request.headers.get("content-type")?.toLowerCase() !== "application/pdf" ||
      !request.body
    ) {
      return fail(415);
    }
    if (Number(request.headers.get("content-length")) > intakeLimits.pdfBytes) {
      return fail(413);
    }
    // Each admitted request owns its body, an inspector, and the reserved object until the write settles.
    if (activeUploads >= 2) {
      return fail(503);
    }
    activeUploads++;
    try {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]);
      const bytes = await readBoundedBody(request.body, intakeLimits.pdfBytes, signal);
      if (signal.aborted) {
        return fail(408);
      }
      if (!bytes) {
        return fail(413);
      }
      if (
        !/^%PDF-\d\.\d/u.test(bytes.toString("latin1", 0, 8)) ||
        !/%%EOF\s*$/u.test(bytes.toString("latin1", Math.max(0, bytes.length - 1024)))
      ) {
        return fail(415);
      }
      const verdict = await inspectSubmittedPdf(bytes, request.signal);
      if (request.signal.aborted) {
        return fail(408);
      }
      if (verdict === "unavailable") {
        return fail(503);
      }
      if (verdict === "invalid") {
        return fail(415);
      }
      const reference = storage.prepareFile(bytes);
      const saved = await repo.register(actor, target, { filename: name.data, reference });
      if (saved.status !== "saved") {
        return savedPdf(saved);
      }
      try {
        await storage.putFile(reference, bytes);
      } catch {
        const discarded = await repo
          .discard(actor, { workspaceSlug: target.workspaceSlug, id: saved.pdf.id })
          .then(
            (removed) => removed,
            () => false,
          );
        if (discarded) {
          await storage.deleteFile(reference.objectKey).catch(() => undefined);
        }
        return fail(503);
      }
      return savedPdf(saved);
    } finally {
      activeUploads--;
    }
  };
};

// The HTTP adapter can represent an empty POST as a zero-byte stream.
const hasUploadBytes = async (request: Request) => {
  if (request.body) {
    for await (const chunk of request.body) {
      if (chunk.byteLength) {
        return true;
      }
    }
  }
  return false;
};

const stagePdf = async (
  request: Request,
  workspaceSlug: string,
  actor: Actor,
  repo: Repository,
  storeUpload: ReturnType<typeof createUploadStore>,
) => {
  const params = new URL(request.url).searchParams;
  const sample = params.get("sample");
  const filename = params.get("filename");
  params.delete("sample");
  params.delete("filename");
  const parsed = uploadTarget.safeParse(Object.fromEntries(params));
  if (!parsed.success) {
    return fail(400);
  }
  const target = { workspaceSlug, ...parsed.data };
  const kind = await repo.uploadAccess(actor, target);
  if (!kind) {
    return fail(404);
  }
  if (
    kind === "demo" &&
    (sample === null || filename !== null || (await hasUploadBytes(request)))
  ) {
    return fail(403);
  }
  if (kind !== "demo" && sample !== null) {
    return fail(400);
  }
  if (kind === "demo") {
    const upload = readDemoPdf(sample);
    return upload
      ? savedPdf(
          await repo.register(actor, target, {
            filename: upload.filename,
            sample: upload.sample,
            byteLength: upload.bytes.byteLength,
          }),
        )
      : fail(400);
  }
  return storeUpload(request, filename, actor, target, repo);
};

const openPdf = async (
  request: Request,
  workspaceSlug: string,
  actor: Actor,
  repo: Repository,
  storage: Storage,
) => {
  const address = readTarget.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!address.success) {
    return fail(404);
  }
  const { data } = address;
  const file =
    "assignmentId" in data
      ? await repo.forReviewer(actor, { workspaceSlug, ...data })
      : await repo.forManager(actor, { workspaceSlug, ...data });
  if (!file) {
    return fail(404);
  }
  let bytes: Uint8Array<ArrayBuffer>;
  if ("sample" in file) {
    const bundled = readDemoPdf(file.sample);
    if (!bundled || bundled.bytes.byteLength !== file.byteLength) {
      return fail(404);
    }
    bytes = new Uint8Array(bundled.bytes);
  } else {
    bytes = await storage.readFile(file.reference);
  }
  const filename = encodeURIComponent(file.filename).replace(
    /['()*]/gu,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  return new Response(bytes, {
    headers: {
      ...privateHeaders,
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename*=UTF-8''${filename}`,
      "Content-Length": String(bytes.byteLength),
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
};

export const createApplicationPdfHttp = (storage: Storage) => {
  const storeUpload = createUploadStore(storage);

  return async (
    request: Request,
    workspaceSlug: string,
    origin: string,
    currentIdentity: () => Promise<Identity>,
    repo: Repository,
  ) => {
    if (request.method !== "GET" && request.method !== "POST") {
      return fail(405);
    }
    if (request.method === "POST" && request.headers.get("origin") !== origin) {
      return fail(403);
    }
    if (!workspaceSlugSchema.safeParse(workspaceSlug).success) {
      return fail(404);
    }
    const identity = await currentIdentity();
    if (identity.status !== "authenticated") {
      return fail(identity.status === "signed_out" ? 401 : 503);
    }
    return request.method === "POST"
      ? stagePdf(request, workspaceSlug, identity.actor, repo, storeUpload)
      : openPdf(request, workspaceSlug, identity.actor, repo, storage);
  };
};
