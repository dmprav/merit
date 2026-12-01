import { and, eq, isNull, sql, type SQL } from "drizzle-orm";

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
import { findCasePdfReference } from "../persistence/projections";
import { applicationPdfs } from "../persistence/schema";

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

const countRows = async (tx: Transaction, where: SQL | undefined) => {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(applicationPdfs)
    .where(where);
  return Number(row?.count ?? 0);
};

const sameTarget = (caseId: string | null) =>
  caseId === null ? isNull(applicationPdfs.caseId) : eq(applicationPdfs.caseId, caseId);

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
    const stagedFor = and(
      eq(applicationPdfs.organizationId, scope.organizationId),
      eq(applicationPdfs.roundId, scope.roundId),
      sameTarget(scope.caseId),
      eq(applicationPdfs.uploaderId, actor.userId),
      isNull(applicationPdfs.attachedAt),
    );
    if (sample) {
      const [existing] = await tx
        .select({
          id: applicationPdfs.id,
          filename: applicationPdfs.filename,
          byteLength: applicationPdfs.byteLength,
        })
        .from(applicationPdfs)
        .where(and(stagedFor, eq(applicationPdfs.sample, sample)))
        .limit(1);
      if (existing) {
        return { status: "saved", pdf: applicationPdfSchema.parse(existing) };
      }
    }
    const workspaceCount = await countRows(
      tx,
      and(
        eq(applicationPdfs.organizationId, scope.organizationId),
        isNull(applicationPdfs.attachedAt),
      ),
    );
    const targetCount = await countRows(tx, stagedFor);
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
    await tx.insert(applicationPdfs).values({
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
  writeWorkspace(db, actor.userId, target.workspaceSlug, async (tx) => {
    const discarded = await tx.execute<{ discarded: boolean }>(
      sql`select merit_discard_staged_pdf(${target.id}::uuid) as discarded`,
    );
    return discarded.rows[0]?.discarded === true;
  });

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
