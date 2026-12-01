import type { Actor } from "@merit/auth";
import type { Database, Transaction } from "@merit/db";
import { writeWorkspace } from "@merit/organizations/transactions";
import { lockPreparationRoundAccess } from "@merit/rounds/locks";
import type { FileReference } from "@merit/storage";

import { canEditIntakeContent } from "../../domain/intake";
import {
  applicationPdfSchema,
  pdfLimits,
  type ApplicationPdf,
  type PdfSample,
} from "../../domain/pdf";
import { findLockedIntakeApplication } from "../persistence/commands/intake";
import { lockApplicationCase } from "../persistence/commands/locks";
import {
  countStagedApplicationPdfs,
  discardOwnedStagedPdf,
  findStagedSamplePdf,
  forgetQueuedFileDeletion as forgetQueuedDeletion,
  insertApplicationPdf,
  nextQueuedFileDeletions as readQueuedFileDeletions,
} from "../persistence/commands/pdfs";
import { findCasePdfReference } from "../persistence/projections";

/** Object keys recorded for deletion. Cleanup removes the object, then the row. */
export const nextQueuedFileDeletions = (db: Database) => readQueuedFileDeletions(db);

export const forgetQueuedFileDeletion = (db: Database, objectKey: string) =>
  forgetQueuedDeletion(db, objectKey);

type Target = { workspaceSlug: string } & ({ applicationId: string } | { roundId: string });

const uploadTarget = async (tx: Transaction, actor: Actor, target: Target) => {
  if ("roundId" in target) {
    const locked = await lockPreparationRoundAccess(tx, actor.userId, {
      workspaceSlug: target.workspaceSlug,
      publicId: target.roundId,
    });
    return locked && !locked.roundEnded
      ? {
          organizationId: locked.organizationId,
          kind: locked.organizationKind,
          roundId: locked.roundId,
          caseId: null,
        }
      : null;
  }
  const locked = await lockApplicationCase(tx, actor.userId, {
    workspaceSlug: target.workspaceSlug,
    publicId: target.applicationId,
  });
  if (!locked || locked.withdrawn || locked.roundEnded) {
    return null;
  }
  const row = await findLockedIntakeApplication(locked);
  return row && canEditIntakeContent(row.application, row.workingRevision)
    ? {
        organizationId: locked.organizationId,
        kind: locked.organizationKind,
        roundId: locked.roundId,
        caseId: locked.caseId,
      }
    : null;
};

export const applicationPdfUploadAccess = (db: Database, actor: Actor, target: Target) =>
  writeWorkspace(
    db,
    actor.userId,
    target.workspaceSlug,
    async (tx) => (await uploadTarget(tx, actor, target))?.kind ?? null,
  );

export type StagedApplicationPdf =
  | { filename: string; reference: FileReference }
  | { filename: string; sample: PdfSample; byteLength: number };

export type ApplicationPdfRegistration =
  | { status: "saved"; pdf: ApplicationPdf }
  | { status: "capped" }
  | { status: "unavailable" };

export const registerApplicationPdf = (
  db: Database,
  actor: Actor,
  target: Target,
  file: StagedApplicationPdf,
): Promise<ApplicationPdfRegistration> =>
  writeWorkspace(db, actor.userId, target.workspaceSlug, async (tx) => {
    const scope = await uploadTarget(tx, actor, target);
    const sample = "sample" in file ? file.sample : null;
    // Demo workspaces can stage only bundled samples. Standard workspaces stage real files.
    if (!scope || (scope.kind === "demo") !== (sample !== null)) {
      return { status: "unavailable" };
    }
    const stagedFor = {
      organizationId: scope.organizationId,
      roundId: scope.roundId,
      caseId: scope.caseId,
      uploaderId: actor.userId,
    };
    if (sample) {
      const existing = await findStagedSamplePdf(tx, { ...stagedFor, sample });
      if (existing) {
        return { status: "saved", pdf: applicationPdfSchema.parse(existing) };
      }
    }
    const workspaceCount = await countStagedApplicationPdfs(tx, {
      organizationId: scope.organizationId,
    });
    const targetCount = await countStagedApplicationPdfs(tx, stagedFor);
    if (
      workspaceCount >= pdfLimits.stagedPerWorkspace ||
      targetCount >= pdfLimits.stagedPerTarget
    ) {
      return { status: "capped" };
    }
    const pdf = applicationPdfSchema.parse({
      id: crypto.randomUUID(),
      filename: file.filename,
      byteLength: "reference" in file ? file.reference.byteLength : file.byteLength,
    });
    await insertApplicationPdf(tx, {
      ...pdf,
      organizationId: scope.organizationId,
      roundId: scope.roundId,
      caseId: scope.caseId,
      uploaderId: actor.userId,
      ...("reference" in file
        ? { objectKey: file.reference.objectKey, sha256: file.reference.sha256 }
        : { sample }),
    });
    return { status: "saved", pdf };
  });

/** Removes one unattached file this person staged. The deletion trigger records an object key. */
export const discardStagedApplicationPdf = (
  db: Database,
  actor: Actor,
  target: { workspaceSlug: string; id: string },
) =>
  writeWorkspace(db, actor.userId, target.workspaceSlug, (tx) =>
    discardOwnedStagedPdf(tx, target.id),
  );

export const readManagerApplicationPdf = (
  db: Database,
  actor: Actor,
  target: { workspaceSlug: string; applicationId: string; id: string },
) =>
  writeWorkspace(db, actor.userId, target.workspaceSlug, async (tx) => {
    const locked = await lockApplicationCase(tx, actor.userId, {
      workspaceSlug: target.workspaceSlug,
      publicId: target.applicationId,
    });
    return locked ? findCasePdfReference(tx, locked.caseId, target.id, actor.userId) : null;
  });
