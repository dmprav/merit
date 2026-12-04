import { describe, expect, test } from "vite-plus/test";

import {
  mayAffectStorybook,
  parseAddedDiffLines,
  parseNumstatZ,
  summarizeDiffSize,
} from "./diff.ts";

describe("PR review diff", () => {
  test("parses NUL-delimited numstat output including renames and binary files", () => {
    const raw = [
      "12\t3\tcapabilities/rounds/business/src/index.ts",
      "-\t-\ttooling/storybook/snapshots/a.png",
      "5\t2\t",
      "old/path.ts",
      "new/path.ts",
      "",
    ].join("\0");

    expect(parseNumstatZ(raw)).toEqual([
      { path: "capabilities/rounds/business/src/index.ts", additions: 12, deletions: 3 },
      { path: "tooling/storybook/snapshots/a.png", additions: 0, deletions: 0 },
      { path: "new/path.ts", additions: 5, deletions: 2 },
    ]);
  });

  test("keeps tabs inside numstat paths", () => {
    expect(parseNumstatZ(["1\t0\tsrc/example\tcase.test.ts", ""].join("\0"))).toEqual([
      { path: "src/example\tcase.test.ts", additions: 1, deletions: 0 },
    ]);
  });

  test("parses added lines with accurate line numbers from unified diff", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,0 +11,2 @@",
      "+// oxlint-disable-next-line no-any",
      "+const x = value as any;",
      "diff --git a/src/deleted.ts b/src/deleted.ts",
      "--- a/src/deleted.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-export const old = 1;",
    ].join("\n");

    expect(parseAddedDiffLines(diff)).toEqual([
      { path: "src/a.ts", line: 11, text: "// oxlint-disable-next-line no-any" },
      { path: "src/a.ts", line: 12, text: "const x = value as any;" },
    ]);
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
      'diff --git "a/src/ta\\tb.ts" "b/src/ta\\tb.ts"',
      '+++ "b/src/ta\\tb \\"q\\".ts"',
      "@@ -0,0 +1 @@",
      "+// eslint-disable-next-line",
    ].join("\n");

    expect(parseAddedDiffLines(diff)).toEqual([
      { path: "src/a.ts", line: 1, text: "export const a = 1;" },
      { path: "src/my file.ts", line: 1, text: "const b = value as any;" },
      { path: "src/café.ts", line: 1, text: "// @ts-ignore" },
      { path: 'src/ta\tb "q".ts', line: 1, text: "// eslint-disable-next-line" },
    ]);
  });

  test("runs the screenshot job for any source the Storybook preview may bundle", () => {
    for (const path of [
      "tooling/storybook/.storybook/preview.tsx",
      "tooling/storybook/.storybook/styles.css",
      "foundation/forms/src/form/form.tsx",
      "foundation/money/src/index.ts",
      "capabilities/grantmaking/business/src/examples/get-example-round.ts",
      "capabilities/grantmaking/web/src/testing/providers.tsx",
      "capabilities/reviews/web/src/views/reviewer/reviewer-screen.stories.tsx",
      "interfaces/product/src/features/grantmaking/my-work.tsx",
    ]) {
      expect(mayAffectStorybook(path), path).toBe(true);
    }
    for (const path of [
      "capabilities/decisions/web/src/views/decision-editor.test.tsx",
      "foundation/ui/src/components/button/README.md",
      "foundation/ui/src/components/button/button.mdx",
      "tooling/verification/pr-screenshots.ts",
      "docs/guides/ui.md",
      "app/src/server/runtime-config.server.ts",
    ]) {
      expect(mayAffectStorybook(path), path).toBe(false);
    }
  });

  test("summarizes prod, test, and docs/other buckets cleanly", () => {
    expect(
      summarizeDiffSize([
        { path: "app/src/index.ts", additions: 10, deletions: 2 },
        { path: "app/src/index.test.ts", additions: 30, deletions: 5 },
        { path: "pnpm-lock.yaml", additions: 500, deletions: 100 },
      ]),
    ).toEqual({
      prod: { files: 1, additions: 10, deletions: 2 },
      tests: { files: 1, additions: 30, deletions: 5 },
      docsOther: { files: 1, additions: 500, deletions: 100 },
    });
  });
});
