import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { runGit } from "../git.ts";
import { sourceDirectoryViolations } from "./source-directories.ts";

const withRepository = (check: (root: string) => void) => {
  const root = mkdtempSync(join(tmpdir(), "merit-source-directories-"));
  try {
    runGit(root, ["init", "--quiet"]);
    check(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

const writeFiles = (root: string, directory: string, count: number) => {
  mkdirSync(join(root, directory), { recursive: true });
  for (let index = 0; index < count; index += 1) {
    writeFileSync(join(root, directory, `file-${index}.ts`), "");
  }
};

it("counts direct tracked and new source files, including ancillary files", () => {
  withRepository((root) => {
    const directory = "app/src/server";
    writeFiles(root, directory, 15);
    writeFiles(root, `${directory}/child`, 15);
    writeFiles(root, "app/tests", 16);
    writeFileSync(join(root, ".gitignore"), "ignored.ts\n");
    runGit(root, ["add", "."]);

    writeFileSync(join(root, directory, "ignored.ts"), "");
    symlinkSync("file-0.ts", join(root, directory, "linked.ts"));
    expect(sourceDirectoryViolations(root)).toEqual([]);

    writeFileSync(join(root, directory, "component.test.ts"), "");
    expect(sourceDirectoryViolations(root)).toEqual([
      "app/src/server has 16 direct files (maximum 15)",
    ]);

    rmSync(join(root, directory, "file-0.ts"));
    expect(sourceDirectoryViolations(root)).toEqual([]);
  });
});

it("exempts the three named collections and checks their subdirectories", () => {
  withRepository((root) => {
    writeFiles(root, "capabilities/grantmaking/business/src/api/queries", 18);
    writeFiles(root, "foundation/forms/src/form", 17);
    writeFiles(root, "interfaces/site/src/features/docs", 20);
    writeFiles(root, "foundation/forms/src/form/child", 16);

    expect(sourceDirectoryViolations(root)).toEqual([
      "foundation/forms/src/form/child has 16 direct files (maximum 15)",
    ]);
  });
});
