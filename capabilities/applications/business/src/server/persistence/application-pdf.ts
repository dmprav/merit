import { and, eq } from "drizzle-orm";

import type { Database, Transaction } from "@merit/db";
import { authorizedWorkspaces } from "@merit/organizations/scope";
import { fundingRounds } from "@merit/rounds/schema";

import { canEditIntakeContent } from "../../domain/intake";
import { pdfSampleSchema, type PdfSample } from "../../domain/pdf";
import { applicationFundingRoundJoin, caseWithdrawn } from "./case-funding";
import { applicationCases, applicationPdfs, materialDrafts } from "./schema";

type ApplicationPdfFile =
  | { filename: string; reference: { objectKey: string; sha256: string; byteLength: number } }
  | { filename: string; sample: PdfSample; byteLength: number };

/** The caller already authorized this case (and the pinned PDF ID for an assigned reviewer). */
export const findCasePdfReference = async (
  db: Database,
  caseId: string,
  id: string,
  stagingUserId?: string,
): Promise<ApplicationPdfFile | null> => {
  const [file] = await db
    .select()
    .from(applicationPdfs)
    .where(and(eq(applicationPdfs.caseId, caseId), eq(applicationPdfs.id, id)));
  if (!file || (file.attachedAt === null && file.uploaderId !== stagingUserId)) {
    return null;
  }
  const sample = pdfSampleSchema.safeParse(file.sample);
  if (sample.success) {
    return { filename: file.filename, sample: sample.data, byteLength: file.byteLength };
  }
  if (!file.objectKey || !file.sha256) {
    return null;
  }
  return {
    filename: file.filename,
    reference: { objectKey: file.objectKey, sha256: file.sha256, byteLength: file.byteLength },
  };
};

type PdfWorkspace = { userId: string; workspaceSlug: string };

export const readPdfCaseAccess = async (
  tx: Transaction,
  { userId, workspaceSlug, applicationId }: PdfWorkspace & { applicationId: string },
) => {
  const workspace = authorizedWorkspaces(tx, userId, "work_on_grants", workspaceSlug);
  const [row] = await tx
    .select({
      caseId: applicationCases.id,
      kind: workspace.kind,
      endedAt: fundingRounds.endedAt,
      withdrawn: caseWithdrawn,
      intakeStatus: applicationCases.intakeStatus,
      draft: { kind: materialDrafts.kind },
    })
    .from(applicationCases)
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .innerJoin(fundingRounds, applicationFundingRoundJoin)
    .leftJoin(materialDrafts, eq(materialDrafts.caseId, applicationCases.id))
    .where(eq(applicationCases.id, applicationId));
  return (
    row && {
      caseId: row.caseId,
      kind: row.kind,
      canUpload: !row.endedAt && !row.withdrawn && canEditIntakeContent(row, row.draft),
    }
  );
};

export const readPdfRoundUploadAccess = async (
  tx: Transaction,
  { userId, workspaceSlug, roundId }: PdfWorkspace & { roundId: string },
) => {
  const workspace = authorizedWorkspaces(tx, userId, "work_on_grants", workspaceSlug);
  const [row] = await tx
    .select({ kind: workspace.kind, endedAt: fundingRounds.endedAt })
    .from(fundingRounds)
    .innerJoin(workspace, eq(workspace.id, fundingRounds.organizationId))
    .where(eq(fundingRounds.id, roundId));
  return row && !row.endedAt ? row.kind : null;
};
