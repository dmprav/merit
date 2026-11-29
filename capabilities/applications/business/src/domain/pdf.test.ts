import { expect, it } from "vite-plus/test";

import { applicationPdfSchema, applicationPdfsSchema, pdfLimits } from "./pdf";

const file = {
  id: "10000000-0000-4000-8000-000000000001",
  filename: "Project proposal.PDF",
  byteLength: pdfLimits.pdfBytes,
};

it.each(["objectKey", "sha256"])("rejects caller-supplied PDF storage field %s", (field) => {
  expect(applicationPdfSchema.safeParse({ ...file, [field]: "caller-supplied" }).success).toBe(
    false,
  );
});

it("accepts PDF filenames up to 255 characters including the extension", () => {
  const filename = "a".repeat(251) + ".pdf";
  expect(applicationPdfSchema.parse({ ...file, filename }).filename).toBe(filename);
  expect(applicationPdfSchema.safeParse({ ...file, filename: "a" + filename }).success).toBe(false);
});

it.each(["   ", "notes\u0007.pdf"])("rejects unusable PDF filename %j", (filename) => {
  expect(applicationPdfSchema.safeParse({ ...file, filename }).success).toBe(false);
});

it("requires an integer byte count", () => {
  expect(applicationPdfSchema.safeParse({ ...file, byteLength: 1.5 }).success).toBe(false);
});

it("requires a UUID for the PDF identifier", () => {
  expect(applicationPdfSchema.safeParse({ ...file, id: "document" }).success).toBe(false);
});

it("accepts up to five distinct PDFs of at most 25 MB each", () => {
  const files = Array.from({ length: 6 }, (_, index) => ({
    ...file,
    id: `10000000-0000-4000-8000-00000000000${index}`,
  }));
  expect(applicationPdfsSchema.safeParse(files.slice(0, 5)).success).toBe(true);
  expect(applicationPdfsSchema.safeParse(files).success).toBe(false);
  for (const invalid of [
    [file, file],
    [{ ...file, byteLength: 0 }],
    [{ ...file, byteLength: pdfLimits.pdfBytes + 1 }],
    [{ ...file, filename: "../proposal.pdf" }],
    [{ ...file, filename: "notes.txt" }],
  ]) {
    expect(applicationPdfsSchema.safeParse(invalid).success).toBe(false);
  }
});
