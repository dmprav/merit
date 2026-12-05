import { Buffer } from "node:buffer";
import type { ExecFileException } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { reportError } from "@merit/telemetry/errors";

import { runPdfInspector } from "./inspector-process.server";

type PdfVerdict = "valid" | "invalid" | "unavailable";

const pageReportBytes = 2 * 1024 * 1024;
// The 40,000-element tagged fixture needs about 8.25 MiB. At 12 MiB each, the two
// upload slots together admit 24 MiB of qpdf stdout plus decoding and parsing overhead.
const structureReportBytes = 12 * 1024 * 1024;
const inspectorDeadlineMs = 10_000;

const hasPdfEnvelope = (bytes: Uint8Array) => {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return (
    /^%PDF-\d\.\d/u.test(buffer.toString("latin1", 0, 8)) &&
    /%%EOF\s*$/u.test(buffer.toString("latin1", Math.max(0, buffer.length - 1024)))
  );
};

// Names that make a viewer run code, navigate on open, submit, launch, or carry another file.
// /EF is the embedded stream on a file specification, including a page file attachment
// that never appears in the EmbeddedFiles name tree. /OnInstantiate is a 3D stream's script.
const activePdfNames = new Set([
  "/AA",
  "/EF",
  "/EmbeddedFiles",
  "/ImportData",
  "/JS",
  "/JavaScript",
  "/Launch",
  "/OnInstantiate",
  "/OpenAction",
  "/RichMedia",
  "/SubmitForm",
  "/XFA",
]);

// A PDF chooses these dictionary keys itself. /Font << /JS ... >> is a font name, not a script.
const resourceNameMaps = new Set([
  "/ColorSpace",
  "/ExtGState",
  "/Font",
  "/Pattern",
  "/Properties",
  "/Shading",
  "/XObject",
]);

// pdfinfo prints document-supplied metadata first, then its own page summary.
// Inspect only the final summary, in the C locale, and check both the physical and visible area of every page.
const hasReadablePages = (output: string) => {
  const summary = output.slice(output.lastIndexOf("\nPages:"));
  const count = /^\nPages:\s+(\d+)\nEncrypted:\s+no\n/u.exec(summary);
  if (!count) {
    return false;
  }

  let mediaPages = 0;
  let cropPages = 0;
  const pageBox = /^Page +(\d+) (MediaBox|CropBox): +(\S+) +(\S+) +(\S+) +(\S+)[ \t]*$/gmu;
  for (const [, page, box, left, bottom, right, top] of summary.matchAll(pageBox)) {
    const width = Number(right) - Number(left);
    const height = Number(top) - Number(bottom);
    const expectedPage = box === "MediaBox" ? ++mediaPages : ++cropPages;
    if (
      Number(page) !== expectedPage ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      return false;
    }
  }
  return mediaPages > 0 && mediaPages === Number(count[1]) && cropPages === mediaPages;
};

const isJsonRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasActiveContent = (
  value: unknown,
  { namesAreResources = false }: { namesAreResources?: boolean } = {},
): boolean => {
  if (typeof value === "string") {
    return activePdfNames.has(value);
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasActiveContent(item));
  }
  if (!isJsonRecord(value)) {
    return false;
  }
  return Object.entries(value).some(([key, child]) => {
    if (!namesAreResources && activePdfNames.has(key)) {
      return true;
    }
    return hasActiveContent(child, {
      namesAreResources: !namesAreResources && resourceNameMaps.has(key),
    });
  });
};

const reportUnavailable = (signal: AbortSignal, message: string) => {
  if (!signal.aborted) {
    reportError(new Error(message), {
      surface: "server",
      operation: "application-pdf.inspect",
    });
  }
};

const pageVerdict = (
  error: ExecFileException | null,
  stdout: string,
  stderr: string,
): PdfVerdict => {
  if (!error) {
    // Poppler can recover a page tree while reporting a structural error.
    return !/^Syntax Error/mu.test(stderr) && hasReadablePages(stdout) ? "valid" : "invalid";
  }
  if (error.code === 99 && /^Syntax Error: Invalid page count 0$/mu.test(stderr)) {
    return "invalid";
  }
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return "invalid";
  }
  if (error.code === 1 && /^(Syntax Error|Command Line Error: Incorrect password)/mu.test(stderr)) {
    return "invalid";
  }
  return "unavailable";
};

// qpdf exit 0 is a finished inspection. Warnings and errors still print JSON, but that report
// can omit objects the original bytes still contain, so it cannot accept the upload.
const structureVerdict = (
  error: ExecFileException | null,
  stdout: string,
  aborted: boolean,
): PdfVerdict => {
  if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return "invalid";
  }
  if (aborted || error?.signal) {
    return "unavailable";
  }
  if (error) {
    if (error.code === 2 || error.code === 3) {
      return "invalid";
    }
    return "unavailable";
  }
  try {
    const parsed: unknown = JSON.parse(stdout.trim());
    if (!isJsonRecord(parsed) || !Array.isArray(parsed.qpdf)) {
      return "invalid";
    }
    return hasActiveContent(parsed) ? "invalid" : "valid";
  } catch {
    return "invalid";
  }
};

export const inspectSubmittedPdf = async (
  bytes: Uint8Array,
  signal: AbortSignal,
  {
    inspectorPath,
    deadlineMs = inspectorDeadlineMs,
  }: { inspectorPath: string | undefined; deadlineMs?: number },
): Promise<PdfVerdict> => {
  if (!hasPdfEnvelope(bytes)) {
    return "invalid";
  }
  const pages = await runPdfInspector(
    ["pdfinfo", "-box", "-f", "1", "-l", "2147483647", "-"],
    bytes,
    signal,
    { maxBuffer: pageReportBytes, deadlineMs, inspectorPath },
  );
  const readable = pageVerdict(pages.error, pages.stdout, pages.stderr);
  if (readable === "unavailable") {
    reportUnavailable(signal, "PDF inspection unavailable.");
  }
  if (readable !== "valid") {
    return readable;
  }
  return inspectStructure(bytes, signal, { deadlineMs, inspectorPath });
};

// qpdf seeks to the cross-reference table, so the PDF has to be a file rather than a pipe.
const inspectStructure = async (
  bytes: Uint8Array,
  signal: AbortSignal,
  { deadlineMs, inspectorPath }: { deadlineMs: number; inspectorPath: string | undefined },
): Promise<PdfVerdict> => {
  const dir = await mkdtemp(join(tmpdir(), "merit-pdf-"));
  try {
    const path = join(dir, "document.pdf");
    await writeFile(path, bytes, { mode: 0o600 });
    const structure = await runPdfInspector(
      ["qpdf", "--json", "--json-stream-data=none", "--", path],
      new Uint8Array(),
      signal,
      { maxBuffer: structureReportBytes, deadlineMs, inspectorPath },
    );
    const verdict = structureVerdict(structure.error, structure.stdout, signal.aborted);
    if (verdict === "unavailable") {
      reportUnavailable(signal, "PDF structure inspection unavailable.");
    }
    return verdict;
  } catch {
    reportUnavailable(signal, "PDF structure inspection unavailable.");
    return "unavailable";
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
