import { z } from "zod";

export const pdfSampleNames = ["proposal", "budget", "revised-budget"] as const;

export const pdfSampleSchema = z.enum(pdfSampleNames);

export type PdfSample = z.infer<typeof pdfSampleSchema>;

/**
 * What the bundled demo samples are called and how long they are, so a seeded row records the
 * size of the file it opens without the business layer reading the app's files. The app's
 * sample test fails when these drift from the bundled files.
 */
export const pdfSampleFiles = {
  proposal: { filename: "Workshop Saturdays proposal.pdf", byteLength: 2559 },
  budget: { filename: "Workshop Saturdays budget.pdf", byteLength: 2358 },
  "revised-budget": { filename: "Workshop Saturdays revised budget.pdf", byteLength: 2398 },
} as const satisfies Record<PdfSample, { filename: string; byteLength: number }>;

export const pdfLimits = {
  pdfsCount: 5,
  pdfBytes: 25_000_000,
  // Three unsaved replacements of a full application, for one person and one round or case.
  stagedPerTarget: 15,
  // Across every manager and target. Uploads to different targets can overshoot it by a few rows.
  stagedPerWorkspace: 100,
} as const;

export const applicationPdfSchema = z.strictObject({
  id: z.uuid(),
  filename: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[^/\\\p{Cc}]+\.pdf$/iu),
  byteLength: z.int().positive().max(pdfLimits.pdfBytes),
});

export type ApplicationPdf = z.infer<typeof applicationPdfSchema>;

export const applicationPdfsSchema = z
  .array(applicationPdfSchema)
  .max(pdfLimits.pdfsCount)
  .refine(
    (files) => new Set(files.map((file) => file.id)).size === files.length,
    "PDFs must be unique.",
  );
