import { expect, test } from "vite-plus/test";

import { parseAddedDiffLines, renderReviewPacket } from "./pr-review-packet.ts";

const packetFor = (addedLines: Parameters<typeof renderReviewPacket>[0]["addedLines"]) =>
  renderReviewPacket({
    changedFiles: [],
    numstat: [],
    addedLines,
    baseMigrationSql: "",
    headMigrationSql: "",
  });

test("reads added lines under the paths git writes for spaces and non-ASCII names", () => {
  // `git diff -U0` ends a path containing a space with a tab and C-quotes non-ASCII paths.
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,0 +1 @@",
    "+export const a = 1;",
    "diff --git a/src/my file.ts b/src/my file.ts",
    "--- a/src/my file.ts\t",
    "+++ b/src/my file.ts\t",
    "@@ -0,0 +1 @@",
    "+const b = value as any;",
    'diff --git "a/src/caf\\303\\251.ts" "b/src/caf\\303\\251.ts"',
    '--- "a/src/caf\\303\\251.ts"',
    '+++ "b/src/caf\\303\\251.ts"',
    "@@ -0,0 +1 @@",
    "+// @ts-ignore",
  ].join("\n");

  expect(parseAddedDiffLines(diff)).toEqual([
    { path: "src/a.ts", line: 1, text: "export const a = 1;" },
    { path: "src/my file.ts", line: 1, text: "const b = value as any;" },
    { path: "src/café.ts", line: 1, text: "// @ts-ignore" },
  ]);
});

test("flags chained skipped and focused Vitest tests", () => {
  const spec = "capabilities/reviews/business/src/domain/policy.test.ts";
  const markdown = packetFor([
    { path: spec, line: 1, text: "test.only.each([1, 2])('focus %s', () => {});" },
    { path: spec, line: 2, text: "it.skip.each([1])('later %s', () => {});" },
    { path: spec, line: 3, text: "it.concurrent.only('focus', () => {});" },
    { path: spec, line: 4, text: "describe.skip.each([1])('suite %s', () => {});" },
  ]);

  for (const line of [1, 2, 3, 4]) {
    expect(markdown).toContain(`${spec}:${line}`);
  }
});
