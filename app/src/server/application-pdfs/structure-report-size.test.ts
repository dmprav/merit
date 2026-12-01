import { expect, it } from "vite-plus/test";

import { inspectSubmittedPdf } from "./validate.server";

// A one-page tagged PDF whose structure tree holds `elements` paragraph elements and no
// active content, the shape long accessible Word or InDesign exports take.
const taggedPdf = (elements: number) => {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 4 0 R /MarkInfo << /Marked true >> >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
    `<< /Type /StructTreeRoot /K [${Array.from({ length: elements }, (_, i) => `${5 + i} 0 R`).join(" ")}] >>`,
    ...Array.from(
      { length: elements },
      (_, i) => `<< /Type /StructElem /S /P /P 4 0 R /Pg 3 0 R /K ${i} >>`,
    ),
  ];
  let body = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
};

it("accepts a static tagged PDF whose structure report outgrows the inspector buffer", async () => {
  const bytes = taggedPdf(40_000);
  expect(bytes.length).toBeLessThan(25 * 1024 * 1024);
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("valid");
}, 60_000);
