import type { Actor } from "@merit/identity";
import type { FileReference } from "@merit/storage";
import { reportError } from "@merit/telemetry/errors";

import type { createPdfRepository } from "../services.server";
import { inspectSubmittedPdf } from "./validate.server";

type PdfUploadRepository = ReturnType<typeof createPdfRepository>;

type PdfUploadTarget = Parameters<PdfUploadRepository["register"]>[1];

export type PdfUploadStorage = {
  prepareFile: (bytes: Uint8Array) => FileReference;
  putFile: (reference: FileReference, bytes: Uint8Array) => Promise<void>;
  deleteFile: (objectKey: string) => Promise<void>;
};

type StagingFailure =
  | { status: "aborted" }
  | { status: "invalid_pdf" }
  | { status: "intake_unavailable" };

type StagingResult = Awaited<ReturnType<PdfUploadRepository["register"]>> | StagingFailure;

export const stageUploadedPdf = async (
  {
    repo,
    storage,
    inspectorPath,
  }: {
    repo: Pick<PdfUploadRepository, "register" | "discard">;
    storage: PdfUploadStorage;
    inspectorPath: string | undefined;
  },
  {
    actor,
    target,
    filename,
    bytes,
    signal,
  }: {
    actor: Actor;
    target: PdfUploadTarget;
    filename: string;
    bytes: Uint8Array;
    signal: AbortSignal;
  },
): Promise<StagingResult> => {
  const verdict = await inspectSubmittedPdf(bytes, signal, { inspectorPath });
  if (signal.aborted) {
    return { status: "aborted" };
  }
  if (verdict === "invalid") {
    return { status: "invalid_pdf" };
  }
  if (verdict === "unavailable") {
    return { status: "intake_unavailable" };
  }

  const reference = storage.prepareFile(bytes);
  const saved = await repo.register(actor, target, { filename, reference });
  if (saved.status !== "saved") {
    return saved;
  }
  try {
    await storage.putFile(reference, bytes);
    return saved;
  } catch (error) {
    reportError(error, { surface: "server", operation: "application-pdf.store" });
    const discarded = await repo
      .discard(actor, { workspaceSlug: target.workspaceSlug, id: saved.pdf.id })
      .catch((discardError: unknown) => {
        reportError(discardError, { surface: "server", operation: "application-pdf.discard" });
        return false;
      });
    if (discarded) {
      await storage.deleteFile(reference.objectKey).catch((cleanupError: unknown) => {
        reportError(cleanupError, { surface: "server", operation: "application-pdf.cleanup" });
      });
    }
    return { status: "intake_unavailable" };
  }
};
