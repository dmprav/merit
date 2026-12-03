import { execFile, type ExecFileException } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { reportError } from "@merit/telemetry/errors";

type PdfVerdict = "valid" | "invalid" | "unavailable";

type InspectorResult = {
  error: ExecFileException | null;
  stdout: string;
  stderr: string;
};

const pageReportBytes = 2 * 1024 * 1024;
const structureReportBytes = 8 * 1024 * 1024;
const inspectorDeadlineMs = 10_000;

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

const hasActiveContent = (value: unknown, namesAreResources = false): boolean => {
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
    return hasActiveContent(child, !namesAreResources && resourceNameMaps.has(key));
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
  signal: AbortSignal,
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
  reportUnavailable(signal, "PDF inspection unavailable.");
  return "unavailable";
};

// qpdf exit 0 is a finished inspection. Warnings and errors still print JSON, but that report
// can omit objects the original bytes still contain, so it cannot accept the upload.
const structureVerdict = (
  error: ExecFileException | null,
  stdout: string,
  signal: AbortSignal,
): PdfVerdict => {
  if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return "invalid";
  }
  if (signal.aborted || error?.signal) {
    reportUnavailable(signal, "PDF structure inspection unavailable.");
    return "unavailable";
  }
  if (error) {
    if (error.code === 2 || error.code === 3) {
      return "invalid";
    }
    reportUnavailable(signal, "PDF structure inspection unavailable.");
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

// Both launchers exec the inspector with an OS memory limit. SIGKILL on the
// wall deadline bounds CPU time as well, even if parsing stops making progress.
const runInspector = (
  args: readonly string[],
  bytes: Uint8Array,
  signal: AbortSignal,
  maxBuffer: number,
  deadlineMs: number,
) =>
  new Promise<InspectorResult>((resolve) => {
    const mac = process.platform === "darwin";
    const command = mac ? "/usr/sbin/taskpolicy" : "/usr/bin/prlimit";
    const limits = mac ? ["-m", "256"] : ["--as=268435456", "--cpu=10", "--"];
    const child = execFile(
      command,
      [...limits, ...args],
      {
        env: { PATH: process.env.PATH, LC_ALL: "C" },
        timeout: deadlineMs,
        killSignal: "SIGKILL",
        maxBuffer,
      },
      (error, stdout, stderr) => {
        signal.removeEventListener("abort", stop);
        resolve({ error, stdout, stderr });
      },
    );

    const stop = () => {
      child.kill("SIGKILL");
    };

    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) {
      stop();
    }
    // An inspector can exit before consuming stdin. Its exit status owns the verdict.
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") {
        stop();
      }
    });
    child.stdin?.end(bytes);
  });

export const inspectSubmittedPdf = async (
  bytes: Uint8Array,
  signal: AbortSignal,
  deadlineMs = inspectorDeadlineMs,
): Promise<PdfVerdict> => {
  const pages = await runInspector(
    ["pdfinfo", "-box", "-f", "1", "-l", "2147483647", "-"],
    bytes,
    signal,
    pageReportBytes,
    deadlineMs,
  );
  const readable = pageVerdict(pages.error, pages.stdout, pages.stderr, signal);
  if (readable !== "valid") {
    return readable;
  }
  return inspectStructure(bytes, signal, deadlineMs);
};

// qpdf seeks to the cross-reference table, so the PDF has to be a file rather than a pipe.
const inspectStructure = async (
  bytes: Uint8Array,
  signal: AbortSignal,
  deadlineMs: number,
): Promise<PdfVerdict> => {
  const dir = await mkdtemp(join(tmpdir(), "merit-pdf-"));
  try {
    const path = join(dir, "document.pdf");
    await writeFile(path, bytes, { mode: 0o600 });
    const structure = await runInspector(
      ["qpdf", "--json", "--json-stream-data=none", "--", path],
      new Uint8Array(),
      signal,
      structureReportBytes,
      deadlineMs,
    );
    return structureVerdict(structure.error, structure.stdout, signal);
  } catch {
    reportUnavailable(signal, "PDF structure inspection unavailable.");
    return "unavailable";
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
