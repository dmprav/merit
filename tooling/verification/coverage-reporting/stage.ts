import { copyFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { REPO_ROOT } from "../../paths.ts";
import { loadWorkspacePackages } from "../workspace-graph.ts";

export const coveragePackageDirectories = (root: string) =>
  loadWorkspacePackages(root)
    .map(({ dir }) => dir)
    .filter((dir) => !dir.startsWith("tooling/"));

export const packageCoverageName = (dir: string) => `${encodeURIComponent(dir)}.json`;

if (import.meta.main) {
  const [output, report] = process.argv.slice(2);
  if (!output || !report) {
    throw new Error("Usage: stage.ts <artifact directory> <Istanbul JSON file or packages>");
  }

  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "root.txt"), realpathSync(REPO_ROOT));
  if (report === "packages") {
    for (const dir of coveragePackageDirectories(REPO_ROOT)) {
      copyFileSync(
        join(REPO_ROOT, dir, "coverage", "coverage-final.json"),
        join(output, packageCoverageName(dir)),
      );
    }
  } else {
    copyFileSync(report, join(output, "coverage.json"));
  }
}
