import { Buffer } from "node:buffer";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { intakeLimits } from "@merit/applications/domain";

import { inspectSubmittedPdf } from "./validate.server";

const inspector = { inspectorPath: process.env.PATH };

it.each([
  ["two-pages.pdf", "valid"],
  ["link.pdf", "valid"],
  ["encrypted.pdf", "invalid"],
  ["no-pages.pdf", "invalid"],
  ["empty-crop.pdf", "invalid"],
  ["zero-width-second-page.pdf", "invalid"],
  ["javascript.pdf", "invalid"],
])("classifies %s as %s", async (name, expected) => {
  const bytes = await readFile(new URL("./fixtures/" + name, import.meta.url));
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal, inspector)).toBe(expected);
});

// A one-page tagged PDF whose structure tree holds `elements` paragraph elements and no
// active content, the shape long accessible Word or InDesign exports take.
const taggedPdf = (elements: number) => {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 4 0 R /MarkInfo << /Marked true >> >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>",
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

it("accepts a static tagged PDF whose structure report exceeds 8 MiB", async () => {
  const bytes = taggedPdf(40_000);
  expect(bytes.length).toBeLessThanOrEqual(intakeLimits.pdfBytes);
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal, inspector)).toBe("valid");
}, 60_000);

// Each blank page fixture has one inspected name in an inert catalog field.
const activeNameFixtures = [
  ["active-name-aa.pdf", "/AA"],
  ["active-name-embedded-files.pdf", "/EmbeddedFiles"],
  ["active-name-import-data.pdf", "/ImportData"],
  ["active-name-javascript.pdf", "/JavaScript"],
  ["active-name-js.pdf", "/JS"],
  ["active-name-launch.pdf", "/Launch"],
  ["active-name-open-action.pdf", "/OpenAction"],
  ["active-name-rich-media.pdf", "/RichMedia"],
  ["active-name-submit-form.pdf", "/SubmitForm"],
  ["active-name-xfa.pdf", "/XFA"],
];
const rejectionNames = new Set([
  "/EF",
  "/OnInstantiate",
  ...activeNameFixtures.map(([, name]) => name),
]);

it.each(activeNameFixtures)("rejects %s carrying only %s", async (fixture, marker) => {
  const bytes = await readFile(new URL("./fixtures/active-names/" + fixture, import.meta.url));
  const names = bytes.toString("latin1").match(/\/[^\s/()[\]{}<>%]+/gu) ?? [];
  expect(names.filter((name) => rejectionNames.has(name))).toEqual([marker]);
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal, inspector)).toBe("invalid");
});

it("rejects JavaScript hidden inside an object stream", async () => {
  const bytes = await readFile(new URL("./fixtures/javascript-object-stream.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).not.toContain("/JavaScript");
  expect(text).not.toContain("/OpenAction");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal, inspector)).toBe("invalid");
});

it("rejects a file attachment outside the EmbeddedFiles name tree", async () => {
  const bytes = await readFile(new URL("./fixtures/file-attachment.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).toContain("/EF");
  expect(text).not.toContain("/EmbeddedFiles");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal, inspector)).toBe("invalid");
});

it("treats a cancelled inspection as unavailable", async () => {
  const bytes = await readFile(new URL("./fixtures/link.pdf", import.meta.url));
  expect(await inspectSubmittedPdf(bytes, AbortSignal.abort(), inspector)).toBe("unavailable");
});

it("rejects a structure report qpdf did not finish cleanly", async () => {
  const bytes = await readFile(new URL("./fixtures/link.pdf", import.meta.url));
  await withStubInspector(
    "qpdf",
    "printf '%s\\n' '{\"qpdf\":[]}'\nexit 3",
    async (inspectorPath) => {
      expect(
        await inspectSubmittedPdf(bytes, new AbortController().signal, { inspectorPath }),
      ).toBe("invalid");
    },
  );
});

it("rejects a complete structure report one byte over 12 MiB", async () => {
  const bytes = await readFile(new URL("./fixtures/link.pdf", import.meta.url));
  const report = '{"qpdf":[]}';
  const padding = 12 * 1024 * 1024 + 1 - report.length;
  await withStubInspector(
    "qpdf",
    `printf '%s' '${report}'\n/usr/bin/head -c ${padding} /dev/zero | /usr/bin/tr '\\000' ' '`,
    async (inspectorPath) => {
      expect(
        await inspectSubmittedPdf(bytes, new AbortController().signal, { inspectorPath }),
      ).toBe("invalid");
    },
  );
});

it("allows a font resource named /JS", async () => {
  const bytes = await readFile(new URL("./fixtures/font-resource.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).toContain("/Font << /JS 5 0 R >>");
  expect(text).toContain("/JS 12 Tf");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal, inspector)).toBe("valid");
});

it("rejects a 3D instantiation script", async () => {
  const bytes = await readFile(new URL("./fixtures/on-instantiate.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).toContain("/OnInstantiate");
  expect(text).not.toContain("/JavaScript");
  expect(text).not.toContain("/JS");
  expect(text).not.toContain("/AA");
  expect(text).not.toContain("/OpenAction");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal, inspector)).toBe("invalid");
});

const withStubInspector = async (
  binary: "pdfinfo" | "qpdf",
  script: string,
  run: (inspectorPath: string) => Promise<void>,
) => {
  const dir = await mkdtemp(join(tmpdir(), "merit-pdf-stub-"));
  try {
    await writeFile(join(dir, binary), "#!/bin/sh\n" + script + "\n", { mode: 0o700 });
    await run(dir + ":" + (inspector.inspectorPath ?? ""));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

it.runIf(process.platform === "linux")(
  "runs the inspector under 256 MiB of address space and 10 s of CPU",
  async () => {
    const bytes = await readFile(new URL("./fixtures/link.pdf", import.meta.url));
    await withStubInspector(
      "pdfinfo",
      '[ "$(ulimit -v)" = 262144 ] && [ "$(ulimit -t)" = 10 ] || exit 70\nPATH=${PATH#*:}\nexec pdfinfo "$@"',
      async (inspectorPath) => {
        expect(
          await inspectSubmittedPdf(bytes, new AbortController().signal, { inspectorPath }),
        ).toBe("valid");
      },
    );
  },
);

it("kills an inspector that outlives the deadline", async () => {
  const bytes = await readFile(new URL("./fixtures/link.pdf", import.meta.url));
  await withStubInspector("pdfinfo", "exec sleep 30", async (inspectorPath) => {
    const started = performance.now();
    expect(
      await inspectSubmittedPdf(bytes, new AbortController().signal, {
        inspectorPath,
        deadlineMs: 100,
      }),
    ).toBe("unavailable");
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
