import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import type { Database, Transaction } from "@merit/db";

import { pdfSampleFiles, type ApplicationPdf, type PdfSample } from "../../../domain/pdf";
import { applicationPdfs, pendingFileDeletions } from "../schema";

type StagedPdfScope = {
  organizationId: string;
  roundId?: string;
  caseId?: string | null;
  uploaderId?: string;
  sample?: PdfSample;
};

export const lockStagedApplicationPdfs = (tx: Transaction, organizationId: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`staged-application-pdfs:${organizationId}`}, 0))`,
  );

const stagedPdfWhere = (scope: StagedPdfScope) =>
  and(
    eq(applicationPdfs.organizationId, scope.organizationId),
    isNull(applicationPdfs.attachedAt),
    scope.roundId ? eq(applicationPdfs.roundId, scope.roundId) : undefined,
    scope.caseId === undefined
      ? undefined
      : scope.caseId === null
        ? isNull(applicationPdfs.caseId)
        : eq(applicationPdfs.caseId, scope.caseId),
    scope.uploaderId ? eq(applicationPdfs.uploaderId, scope.uploaderId) : undefined,
    scope.sample ? eq(applicationPdfs.sample, scope.sample) : undefined,
  );

/** Unattached files matching the scope. Registration holds the workspace's staging lock. */
export const countStagedApplicationPdfs = async (tx: Transaction, scope: StagedPdfScope) => {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(applicationPdfs)
    .where(stagedPdfWhere(scope));
  return Number(row?.count ?? 0);
};

/** The unattached copy of one bundled sample for this person and target. */
export const findStagedSamplePdf = async (
  tx: Transaction,
  scope: StagedPdfScope & { sample: PdfSample },
) => {
  const [row] = await tx
    .select({
      id: applicationPdfs.id,
      filename: applicationPdfs.filename,
      byteLength: applicationPdfs.byteLength,
    })
    .from(applicationPdfs)
    .where(stagedPdfWhere(scope))
    .limit(1);
  return row ?? null;
};

export const insertApplicationPdf = (tx: Transaction, row: typeof applicationPdfs.$inferInsert) =>
  tx.insert(applicationPdfs).values(row);

/**
 * Attaches a bundled sample to a prepared case, uploaded and attached when its material version
 * was recorded. A sample has no stored object, so deleting the row records no object deletion.
 */
export const insertDemoApplicationPdf = (
  tx: Transaction,
  value: {
    id: string;
    organizationId: string;
    roundId: string;
    caseId: string;
    uploaderId: string;
    sample: PdfSample;
    recordedAt: Date;
  },
) => {
  const { filename, byteLength } = pdfSampleFiles[value.sample];
  return insertApplicationPdf(tx, {
    id: value.id,
    organizationId: value.organizationId,
    roundId: value.roundId,
    caseId: value.caseId,
    uploaderId: value.uploaderId,
    sample: value.sample,
    filename,
    byteLength,
    createdAt: value.recordedAt,
    attachedAt: value.recordedAt,
  });
};

/** The next object keys recorded for deletion. Cleanup removes the object, then the row. */
export const nextQueuedFileDeletions = async (db: Database) => {
  const result = await db.execute<{ object_key: string }>(
    sql`select ${pendingFileDeletions.objectKey} from ${pendingFileDeletions} order by ${pendingFileDeletions.enqueuedAt}, ${pendingFileDeletions.objectKey} limit 100`,
  );
  return result.rows.map(({ object_key }) => object_key);
};

export const forgetQueuedFileDeletion = (db: Database, objectKey: string) =>
  db.execute(
    sql`delete from ${pendingFileDeletions} where ${pendingFileDeletions.objectKey} = ${objectKey}`,
  );

/** Includes staged uploads and references from historical application material. */
export const retainedApplicationFileKeys = async (db: Database) => {
  const result = await db.execute<{ object_key: string }>(
    sql`select ${applicationPdfs.objectKey} from ${applicationPdfs} where ${applicationPdfs.objectKey} is not null`,
  );
  return new Set(result.rows.map(({ object_key }) => object_key));
};

/** Removes one unattached file staged by the current actor. The trigger records any object key. */
export const discardOwnedStagedPdf = async (tx: Transaction, id: string) => {
  const discarded = await tx.execute<{ discarded: boolean }>(
    sql`select merit_discard_staged_pdf(${id}::uuid) as discarded`,
  );
  return discarded.rows[0]?.discarded === true;
};

type PdfScope = { organizationId: string; roundId: string; userId: string; caseId: string | null };

/** The caller holds the target round or case lock until the intake snapshot and binding commit. */
export const canAttachApplicationPdfs = async (
  tx: Transaction,
  scope: PdfScope,
  files: ApplicationPdf[],
) => {
  if (!files.length) {
    return true;
  }
  const rows = await tx
    .select()
    .from(applicationPdfs)
    .where(
      and(
        eq(applicationPdfs.organizationId, scope.organizationId),
        eq(applicationPdfs.roundId, scope.roundId),
        scope.caseId === null
          ? isNull(applicationPdfs.caseId)
          : eq(applicationPdfs.caseId, scope.caseId),
        inArray(
          applicationPdfs.id,
          files.map((file) => file.id),
        ),
      ),
    )
    .orderBy(applicationPdfs.id)
    .for("update");
  return files.every((file) =>
    rows.some(
      (row) =>
        row.id === file.id &&
        row.filename === file.filename &&
        row.byteLength === file.byteLength &&
        (row.attachedAt !== null || row.uploaderId === scope.userId),
    ),
  );
};

export const bindApplicationPdfs = async (
  tx: Transaction,
  caseId: string,
  files: ApplicationPdf[],
) => {
  if (files.length) {
    await tx
      .update(applicationPdfs)
      .set({ caseId, attachedAt: sql`clock_timestamp()` })
      .where(
        and(
          inArray(
            applicationPdfs.id,
            files.map((file) => file.id),
          ),
          isNull(applicationPdfs.attachedAt),
        ),
      );
  }
};
