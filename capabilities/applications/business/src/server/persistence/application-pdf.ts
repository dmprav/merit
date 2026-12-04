import { and, eq } from "drizzle-orm";

import type { Database } from "@merit/db";

import { pdfSampleSchema, type PdfSample } from "../../domain/pdf";
import { applicationPdfs } from "./schema";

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
