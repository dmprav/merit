import { execFile } from "node:child_process";

import { reportError } from "@merit/telemetry/errors";

// pdfinfo prints document-supplied metadata first, then its own page summary.
// Inspect only the final summary, in the C locale, and request every MediaBox.
const hasReadablePages = (output: string) => {
  const summary = output.slice(output.lastIndexOf("\nPages:"));
  const count = /^\nPages:\s+(\d+)\nEncrypted:\s+no\n/u.exec(summary);
  if (!count) {
    return false;
  }

  let pages = 0;
  const mediaBox = /^Page +(\d+) MediaBox: +(\S+) +(\S+) +(\S+) +(\S+)[ \t]*$/gmu;
  for (const [, page, left, bottom, right, top] of summary.matchAll(mediaBox)) {
    const width = Number(right) - Number(left);
    const height = Number(top) - Number(bottom);
    pages++;
    if (
      Number(page) !== pages ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      return false;
    }
  }
  return pages > 0 && pages === Number(count[1]);
};

// Both launchers exec the inspector with an OS memory limit. SIGKILL on the
// wall deadline bounds CPU time as well, even if parsing stops making progress.
export const inspectSubmittedPdf = (bytes: Uint8Array, signal: AbortSignal) =>
  new Promise<"valid" | "invalid" | "unavailable">((resolve) => {
    const mac = process.platform === "darwin";
    const command = mac ? "/usr/sbin/taskpolicy" : "/usr/bin/prlimit";
    const limits = mac ? ["-m", "256"] : ["--as=268435456", "--cpu=10", "--"];
    const child = execFile(
      command,
      [...limits, "pdfinfo", "-box", "-f", "1", "-l", "2147483647", "-"],
      {
        env: { PATH: process.env.PATH, LC_ALL: "C" },
        timeout: 10_000,
        killSignal: "SIGKILL",
        maxBuffer: 2 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        signal.removeEventListener("abort", stop);
        if (!error) {
          // Poppler can recover a page tree while reporting a structural error.
          return resolve(
            !/^Syntax Error/mu.test(stderr) && hasReadablePages(stdout) ? "valid" : "invalid",
          );
        }
        if (
          error.code === 1 &&
          /^(Syntax Error|Command Line Error: Incorrect password)/mu.test(stderr)
        ) {
          return resolve("invalid");
        }
        if (!signal.aborted) {
          reportError(new Error("PDF inspection unavailable."), {
            surface: "server",
            operation: "application-pdf.inspect",
          });
        }
        resolve("unavailable");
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
