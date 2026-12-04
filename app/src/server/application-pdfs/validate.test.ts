import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { inspectSubmittedPdf } from "./validate.server";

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
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe(expected);
});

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
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("invalid");
});

it("rejects JavaScript hidden inside an object stream", async () => {
  const bytes = await readFile(new URL("./fixtures/javascript-object-stream.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).not.toContain("/JavaScript");
  expect(text).not.toContain("/OpenAction");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("invalid");
});

it("rejects a file attachment outside the EmbeddedFiles name tree", async () => {
  const bytes = await readFile(new URL("./fixtures/file-attachment.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).toContain("/EF");
  expect(text).not.toContain("/EmbeddedFiles");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("invalid");
});

it("treats a cancelled inspection as unavailable", async () => {
  const bytes = await readFile(new URL("./fixtures/link.pdf", import.meta.url));
  expect(await inspectSubmittedPdf(bytes, AbortSignal.abort())).toBe("unavailable");
});

it("rejects a structure report qpdf did not finish cleanly", async () => {
  const bytes = await readFile(new URL("./fixtures/link.pdf", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "merit-pdf-qpdf-"));
  const previous = process.env.PATH;
  await writeFile(join(dir, "qpdf"), "#!/bin/sh\nprintf '%s\\n' '{\"qpdf\":[]}'\nexit 3\n", {
    mode: 0o700,
  });
  process.env.PATH = dir + ":" + (previous ?? "");
  try {
    expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("invalid");
  } finally {
    process.env.PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

it("allows a font resource named /JS", async () => {
  const bytes = await readFile(new URL("./fixtures/font-resource.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).toContain("/Font << /JS 5 0 R >>");
  expect(text).toContain("/JS 12 Tf");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("valid");
});

it("rejects a 3D instantiation script", async () => {
  const bytes = await readFile(new URL("./fixtures/on-instantiate.pdf", import.meta.url));
  const text = bytes.toString("latin1");
  expect(text).toContain("/OnInstantiate");
  expect(text).not.toContain("/JavaScript");
  expect(text).not.toContain("/JS");
  expect(text).not.toContain("/AA");
  expect(text).not.toContain("/OpenAction");
  expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("invalid");
});

const withStubPdfinfo = async (script: string, run: () => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), "merit-pdf-stub-"));
  const previous = process.env.PATH;
  await writeFile(join(dir, "pdfinfo"), "#!/bin/sh\n" + script + "\n", { mode: 0o700 });
  process.env.PATH = dir + ":" + (previous ?? "");
  try {
    await run();
  } finally {
    process.env.PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
};

it.runIf(process.platform === "linux")(
  "runs the inspector under 256 MiB of address space and 10 s of CPU",
  async () => {
    const bytes = await readFile(new URL("./fixtures/link.pdf", import.meta.url));
    await withStubPdfinfo(
      '[ "$(ulimit -v)" = 262144 ] && [ "$(ulimit -t)" = 10 ] || exit 70\nPATH=${PATH#*:}\nexec pdfinfo "$@"',
      async () => {
        expect(await inspectSubmittedPdf(bytes, new AbortController().signal)).toBe("valid");
      },
    );
  },
);

it("kills an inspector that outlives the deadline", async () => {
  const bytes = await readFile(new URL("./fixtures/link.pdf", import.meta.url));
  await withStubPdfinfo("exec sleep 30", async () => {
    const started = performance.now();
    expect(await inspectSubmittedPdf(bytes, new AbortController().signal, 100)).toBe("unavailable");
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
