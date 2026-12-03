import { copyFileSync, mkdirSync, readdirSync, type Dirent } from "node:fs";
import { join, relative, sep } from "node:path";

const skippedDirectories = new Set(["node_modules", ".git", "dist", ".output"]);
const reportPrefix = "vitest-package-";

export const vitestReportLabel = (label: string) =>
  label.startsWith(reportPrefix)
    ? decodeURIComponent(label.slice(reportPrefix.length)) || "workspace"
    : label;

const readDirectory = (directory: string): Dirent[] => {
  try {
    return readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** Collects the reports left by parallel package tasks without searching dependencies. */
export const stagePackageReports = (workspaceRoot: string, reportDir: string) => {
  mkdirSync(reportDir, { recursive: true });
  const pending = [workspaceRoot];
  for (let directory = pending.pop(); directory !== undefined; directory = pending.pop()) {
    for (const entry of readDirectory(directory)) {
      const path = join(directory, entry.name);
      if (entry.isDirectory() && !skippedDirectories.has(entry.name)) {
        pending.push(path);
      } else if (entry.isFile() && entry.name === ".vitest-report.json") {
        const label = relative(workspaceRoot, directory).split(sep).join("/");
        const fileName = `${reportPrefix}${encodeURIComponent(label)}.json`;
        copyFileSync(path, join(reportDir, fileName));
      }
    }
  }
};

if (import.meta.main) {
  const reportDir = process.env.MERIT_CI_REPORT_DIR;
  if (!reportDir) {
    throw new Error("MERIT_CI_REPORT_DIR is required.");
  }
  stagePackageReports(process.cwd(), reportDir);
}
