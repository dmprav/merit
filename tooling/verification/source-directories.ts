import { lstatSync } from "node:fs";
import { join, posix } from "node:path";

import { runGit } from "../git.ts";
import { REPO_ROOT } from "../paths.ts";

const MAX_DIRECT_FILES = 15;
const EXCEPTIONS = new Set([
  "capabilities/grantmaking/business/src/api/queries",
  "foundation/forms/src/form",
  "interfaces/site/src/features/docs",
]);

export const sourceDirectoryViolations = (root: string): string[] => {
  const paths = runGit(root, [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "--deduplicate",
    "-z",
    "--",
    ":(glob)**/src/**",
  ]);
  const counts = new Map<string, number>();

  for (const path of paths.split("\0").filter(Boolean)) {
    const directory = posix.dirname(path);
    if (
      EXCEPTIONS.has(directory) ||
      !lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile()
    ) {
      continue;
    }
    counts.set(directory, (counts.get(directory) ?? 0) + 1);
  }

  return [...counts]
    .filter(([, count]) => count > MAX_DIRECT_FILES)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([directory, count]) =>
        `${directory} has ${count} direct files (maximum ${MAX_DIRECT_FILES})`,
    );
};

if (import.meta.main) {
  const violations = sourceDirectoryViolations(REPO_ROOT);
  if (violations.length) {
    console.error(violations.join("\n"));
    process.exitCode = 1;
  }
}
