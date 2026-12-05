import { execFile, type ExecFileException } from "node:child_process";

type InspectorResult = {
  error: ExecFileException | null;
  stdout: string;
  stderr: string;
};

// Both launchers exec the inspector with an OS memory limit. SIGKILL on the
// wall deadline bounds CPU time as well, even if parsing stops making progress.
export const runPdfInspector = (
  args: readonly ["pdfinfo" | "qpdf", ...string[]],
  bytes: Uint8Array,
  signal: AbortSignal,
  {
    maxBuffer,
    deadlineMs,
    inspectorPath,
  }: { maxBuffer: number; deadlineMs: number; inspectorPath: string | undefined },
) =>
  new Promise<InspectorResult>((resolve) => {
    const mac = process.platform === "darwin";
    const command = mac ? "/usr/sbin/taskpolicy" : "/usr/bin/prlimit";
    const limits = mac ? ["-m", "256"] : ["--as=268435456", "--cpu=10", "--"];
    const child = execFile(
      command,
      [...limits, ...args],
      {
        env: { PATH: inspectorPath, LC_ALL: "C" },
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
