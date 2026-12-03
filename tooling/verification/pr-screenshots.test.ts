import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PNG } from "pngjs";
import { describe, expect, test } from "vite-plus/test";

import { diffPngBuffers, diffPngFiles } from "./pr-screenshots-diff.ts";
import {
  buildImporterGraph,
  buildScreenshotRawUrl,
  cleanupPrScreenshotsFromOrphanBranch,
  evaluateCapturedDiffs,
  EVERY_STORY,
  findRemovedStories,
  MAX_CANDIDATE_STORIES,
  parseCleanupArgs,
  parsePublishArgs,
  parseSelectArgs,
  previewStatsSchema,
  publishScreenshotsToOrphanBranch,
  resolveStatsModulePath,
  resolveStoryImportPath,
  SCREENSHOT_BRANCH,
  selectStoriesForPr,
} from "./pr-screenshots.ts";

const makeSolidPng = (
  width: number,
  height: number,
  [r, g, b, a]: [number, number, number, number] = [255, 255, 255, 255],
  paintPixel?: (x: number, y: number) => [number, number, number, number] | undefined,
): Buffer => {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [pr, pg, pb, pa] = paintPixel?.(x, y) ?? [r, g, b, a];
      const idx = (y * width + x) * 4;
      png.data[idx] = pr;
      png.data[idx + 1] = pg;
      png.data[idx + 2] = pb;
      png.data[idx + 3] = pa;
    }
  }
  return PNG.sync.write(png);
};

describe("pr-screenshots", () => {
  test("resolves Storybook importPath values relative to tooling/storybook", () => {
    expect(
      resolveStoryImportPath("../../foundation/ui/src/components/button/button.stories.tsx"),
    ).toBe("foundation/ui/src/components/button/button.stories.tsx");
    expect(
      resolveStoryImportPath("../../capabilities/reviews/web/src/views/banner.stories.tsx"),
    ).toBe("capabilities/reviews/web/src/views/banner.stories.tsx");
  });

  const story = (id: string, importPath: string, type = "story") => ({
    id,
    title: id.split("--")[0] ?? id,
    name: id.split("--")[1] ?? id,
    type,
    importPath: `../../${importPath}`,
  });

  const indexEntries = Object.fromEntries(
    [
      story("button--docs", "foundation/ui/src/button/button.stories.tsx", "docs"),
      story("button--overview", "foundation/ui/src/button/button.stories.tsx"),
      story("button--disabled", "foundation/ui/src/button/button.stories.tsx"),
      story("dialog--default", "foundation/ui/src/dialog/dialog.stories.tsx"),
      story("dialog--long", "foundation/ui/src/dialog/dialog.stories.tsx"),
      story("editor--empty", "capabilities/grantmaking/web/src/views/editor.stories.tsx"),
      story("history--three", "capabilities/grantmaking/web/src/views/history.stories.tsx"),
      story("ai-review--running", "interfaces/product/src/features/reviews/ai-review.stories.tsx"),
      story("ai-review--failed", "interfaces/product/src/features/reviews/ai-review.stories.tsx"),
    ].map((entry) => [entry.id, entry]),
  );

  /** A preview where capability messages flow through the global product message barrel. */
  const stats = {
    modules: [
      {
        name: "./../../foundation/ui/src/button/button.tsx",
        reasons: [
          { moduleName: "./../../foundation/ui/src/button/button.stories.tsx" },
          { moduleName: "./../../foundation/ui/src/dialog/dialog.tsx" },
          { moduleName: "./../../capabilities/decisions/web/src/views/decision-editor.tsx" },
        ],
      },
      {
        name: "./../../foundation/ui/src/button/button.module.css?used",
        reasons: [{ moduleName: "./../../foundation/ui/src/button/button.tsx" }],
      },
      {
        name: "./../../foundation/ui/src/dialog/dialog.tsx",
        reasons: [{ moduleName: "./../../foundation/ui/src/dialog/dialog.stories.tsx" }],
      },
      {
        name: "./../../capabilities/decisions/web/src/views/decision-editor.tsx",
        reasons: [
          { moduleName: "./../../capabilities/grantmaking/web/src/views/editor.stories.tsx" },
        ],
      },
      {
        name: "./../../capabilities/reviews/web/src/views/ai-review/messages.en.ts",
        reasons: [{ moduleName: "./../../capabilities/reviews/web/src/messages.tsx" }],
      },
      {
        name: "./../../capabilities/reviews/web/src/messages.tsx",
        reasons: [{ moduleName: "./../../interfaces/product/src/app/messages.tsx" }],
      },
      {
        name: "./../../interfaces/product/src/app/messages.tsx",
        reasons: [
          { moduleName: "./../../capabilities/grantmaking/web/src/views/editor.stories.tsx" },
          { moduleName: "./../../capabilities/grantmaking/web/src/views/history.stories.tsx" },
          { moduleName: "./../../interfaces/product/src/features/reviews/ai-review.stories.tsx" },
        ],
      },
      {
        name: "./../../capabilities/reviews/web/src/views/ai-review/ai-review-content.tsx",
        reasons: [
          { moduleName: "./../../interfaces/product/src/features/reviews/ai-review.stories.tsx" },
        ],
      },
      {
        name: "./../../foundation/ui/src/tokens.css",
        reasons: [{ moduleName: "./.storybook/preview.tsx" }],
      },
      {
        name: "./.storybook/preview.tsx",
        reasons: [{ moduleName: "/virtual:/@storybook/builder-vite/project-annotations.js" }],
      },
      {
        name: "./../../node_modules/.pnpm/react@19/node_modules/react/index.js",
        reasons: [{ moduleName: "./../../foundation/ui/src/button/button.tsx" }],
      },
      ...[
        "foundation/ui/src/button/button.stories.tsx",
        "foundation/ui/src/dialog/dialog.stories.tsx",
        "capabilities/grantmaking/web/src/views/editor.stories.tsx",
        "capabilities/grantmaking/web/src/views/history.stories.tsx",
        "interfaces/product/src/features/reviews/ai-review.stories.tsx",
      ].map((path) => ({
        name: `./../../${path}`,
        reasons: [{ moduleName: "/virtual:/@storybook/builder-vite/storybook-stories.js" }],
      })),
    ],
  };
  const importers = buildImporterGraph(previewStatsSchema.parse(stats));

  const select = (
    changedPaths: string[],
    maxStories?: number,
    priorityStoryIds: readonly string[] = [],
  ) => selectStoriesForPr({ changedPaths, indexEntries, importers, maxStories, priorityStoryIds });

  test("maps preview-stats module names to repository paths", () => {
    expect(resolveStatsModulePath("./../../foundation/ui/src/button/button.tsx")).toBe(
      "foundation/ui/src/button/button.tsx",
    );
    expect(resolveStatsModulePath("./../../foundation/ui/src/a.module.css?used")).toBe(
      "foundation/ui/src/a.module.css",
    );
    expect(resolveStatsModulePath("./.storybook/preview.tsx")).toBe(
      "tooling/storybook/.storybook/preview.tsx",
    );
    expect(resolveStatsModulePath("/virtual:/@storybook/builder-vite/project-annotations.js")).toBe(
      EVERY_STORY,
    );
    expect(resolveStatsModulePath("/virtual:/@storybook/builder-vite/storybook-stories.js")).toBe(
      null,
    );
    expect(resolveStatsModulePath("\0vite/preload-helper.js")).toBe(null);
    expect(resolveStatsModulePath("./../../node_modules/.pnpm/react/index.js")).toBe(null);
    expect(importers.get("foundation/ui/src/button/button.tsx")).toEqual(
      new Set([
        "foundation/ui/src/button/button.stories.tsx",
        "foundation/ui/src/dialog/dialog.tsx",
        "capabilities/decisions/web/src/views/decision-editor.tsx",
      ]),
    );
  });

  test("screens all variants of the nearest story tier before indirect files", () => {
    const result = select(["foundation/ui/src/button/button.module.css"], 4);

    // button.stories imports button.tsx (nearest non-preview distance 2), so all of its variants
    // come first as primary candidates; dialog.stories and editor.stories follow at distance 3.
    expect(result.selected.map((s) => ({ id: s.id, direct: s.direct }))).toEqual([
      { id: "button--overview", direct: true },
      { id: "button--disabled", direct: true },
      { id: "editor--empty", direct: false },
      { id: "dialog--default", direct: false },
    ]);
    expect(result.affected).toEqual({ storyFiles: 3, directStoryFiles: 0 });
  });

  test("selects all variants of directly affected files ahead of indirect stories", () => {
    const result = select([
      "foundation/ui/src/button/button.tsx",
      "foundation/ui/src/dialog/dialog.stories.tsx",
    ]);

    // dialog.stories (distance 0) and button.stories (distance 1) are direct; editor.stories is indirect.
    expect(result.selected.map((s) => ({ id: s.id, direct: s.direct }))).toEqual([
      { id: "dialog--default", direct: true },
      { id: "button--overview", direct: true },
      { id: "dialog--long", direct: true },
      { id: "button--disabled", direct: true },
      { id: "editor--empty", direct: false },
    ]);
    expect(result.affected).toEqual({ storyFiles: 3, directStoryFiles: 2 });
  });

  test("avoids global message barrel fan-out and seeds sibling views for co-located copy edits", () => {
    const result = select(["capabilities/reviews/web/src/views/ai-review/messages.en.ts"]);

    // Sibling ai-review-content.tsx reaches ai-review.stories directly (all variants),
    // while interfaces/product/src/app/messages.tsx does not fan out to editor/history stories.
    expect(result.selected.map((s) => ({ id: s.id, direct: s.direct }))).toEqual([
      { id: "ai-review--running", direct: true },
      { id: "ai-review--failed", direct: true },
    ]);
    expect(result.affected).toEqual({ storyFiles: 1, directStoryFiles: 1 });
  });

  test("still traverses global message aggregators when the aggregator file itself changes", () => {
    const result = select(["interfaces/product/src/app/messages.tsx"]);

    expect(result.affected).toEqual({ storyFiles: 3, directStoryFiles: 3 });
    expect(result.selected.map((s) => s.id)).toContain("editor--empty");
    expect(result.selected.map((s) => s.id)).toContain("history--three");
    expect(result.selected.map((s) => s.id)).toContain("ai-review--running");
  });

  test("puts a story beside a changed module ahead of other story files at the same distance", () => {
    const result = select([
      "foundation/ui/src/dialog/dialog.tsx",
      "capabilities/decisions/web/src/views/decision-editor.tsx",
    ]);

    // Both story files import a changed module; editor.stories would sort first by path.
    expect(result.selected.map((s) => s.id)).toEqual([
      "dialog--default",
      "editor--empty",
      "dialog--long",
    ]);
  });

  test("prioritizes curated visual targets when a change reaches every story", () => {
    const result = select(["foundation/ui/src/tokens.css"], 4, [
      "dialog--long",
      "button--disabled",
    ]);

    expect(result.selected.map((s) => s.id)).toEqual([
      "dialog--long",
      "button--disabled",
      "editor--empty",
      "history--three",
    ]);
    expect(result.affected).toEqual({ storyFiles: 5, directStoryFiles: 0 });
  });

  test("does not seed an unchanged sibling messages.tsx aggregator next to a colocated copy edit", () => {
    const importersWithColocatedAggregator = new Map(importers);
    importersWithColocatedAggregator.set(
      "capabilities/reviews/web/src/views/ai-review/messages.tsx",
      new Set(["capabilities/grantmaking/web/src/views/history.stories.tsx"]),
    );
    const result = selectStoriesForPr({
      changedPaths: ["capabilities/reviews/web/src/views/ai-review/messages.en.ts"],
      indexEntries,
      importers: importersWithColocatedAggregator,
      priorityStoryIds: [],
    });

    expect(result.selected.map((s) => s.id)).toEqual(["ai-review--running", "ai-review--failed"]);
    expect(result.selected.map((s) => s.id)).not.toContain("history--three");
  });

  test("preserves local primary story tier when preview also changes at the same distance", () => {
    const result = select(
      ["foundation/ui/src/button/button.module.css", "tooling/storybook/.storybook/preview.tsx"],
      4,
      ["history--three", "dialog--long"],
    );

    // button.stories is explicitly 2 steps from button.module.css while preview puts every story
    // at distance 2; button variants stay primary ahead of curated preview-only stories.
    expect(result.selected.map((s) => ({ id: s.id, direct: s.direct }))).toEqual([
      { id: "button--overview", direct: true },
      { id: "button--disabled", direct: true },
      { id: "history--three", direct: false },
      { id: "dialog--long", direct: false },
    ]);
  });

  test("counts no story file as direct when the Storybook preview itself changes", () => {
    const result = select(["tooling/storybook/.storybook/preview.tsx"], 1);

    expect(result.selected.map((s) => s.id)).toEqual(["editor--empty"]);
    expect(result.affected).toEqual({ storyFiles: 5, directStoryFiles: 0 });
  });

  test("selects a changed story file first even when the stats do not list it", () => {
    const newStory = story("banner--default", "foundation/ui/src/banner/banner.stories.tsx");
    const result = selectStoriesForPr({
      changedPaths: [
        "foundation/ui/src/banner/banner.stories.tsx",
        "capabilities/decisions/web/src/views/decision-editor.tsx",
      ],
      indexEntries: { ...indexEntries, [newStory.id]: newStory },
      importers,
      priorityStoryIds: [],
    });

    expect(result.selected.map((s) => s.id)).toEqual(["banner--default", "editor--empty"]);
    expect(result.affected).toEqual({ storyFiles: 2, directStoryFiles: 2 });
  });

  test("selects nothing for changes no story bundles, such as tests, server code, and docs", () => {
    expect(
      select([
        "capabilities/decisions/web/src/views/decision-editor.test.tsx",
        "interfaces/product/src/features/grantmaking/data/server/recommendations.functions.ts",
        "docs/README.md",
      ]),
    ).toEqual({ selected: [], affected: { storyFiles: 0, directStoryFiles: 0 } });
  });

  test("finds removed stories only for changed story files", () => {
    const baseEntries = {
      ...indexEntries,
      "dialog--legacy": story("dialog--legacy", "foundation/ui/src/dialog/dialog.stories.tsx"),
      "history--old": story(
        "history--old",
        "capabilities/grantmaking/web/src/views/history.stories.tsx",
      ),
    };

    expect(
      findRemovedStories(
        ["foundation/ui/src/dialog/dialog.stories.tsx"],
        baseEntries,
        indexEntries,
      ),
    ).toEqual([
      {
        storyId: "dialog--legacy",
        title: "dialog",
        name: "legacy",
        storyFile: "foundation/ui/src/dialog/dialog.stories.tsx",
      },
    ]);
  });

  test("diffs PNG buffers for identical, pixel-changed, and resized captures", () => {
    const base = makeSolidPng(10, 10, [255, 255, 255, 255]);
    const same = makeSolidPng(10, 10, [255, 255, 255, 255]);
    const identical = diffPngBuffers(base, same);
    expect(identical.result.changed).toBe(false);
    expect(identical.result.diffPixels).toBe(0);
    expect(identical.diffBuffer).toBeNull();

    const changedHead = makeSolidPng(10, 10, [255, 255, 255, 255], (x, y) =>
      x < 5 && y < 2 ? [10, 10, 10, 255] : undefined,
    );
    const modified = diffPngBuffers(base, changedHead);
    expect(modified.result.changed).toBe(true);
    expect(modified.result.dimensionChanged).toBe(false);
    expect(modified.result.diffPixels).toBeGreaterThan(0);
    expect(modified.result.changedRatio).toBeCloseTo(modified.result.diffPixels / 100);
    expect(modified.diffBuffer).not.toBeNull();

    // Appending a white strip changes dimensions even when the overlapping pixels match.
    const tallerHead = makeSolidPng(10, 14, [255, 255, 255, 255]);
    const resized = diffPngBuffers(base, tallerHead);
    expect(resized.result.changed).toBe(true);
    expect(resized.result.dimensionChanged).toBe(true);
    expect(resized.result.diffPixels).toBe(40);
    expect(resized.result.totalPixels).toBe(140);
    expect(resized.diffBuffer).not.toBeNull();
  });

  test("evaluates captured diffs, discards unchanged stories, and ranks direct changes first", () => {
    const temp = mkdtempSync(join(tmpdir(), "merit-shots-diff-"));
    try {
      const writePng = (name: string, buf: Buffer) => {
        const file = join(temp, name);
        writeFileSync(file, buf);
        return file;
      };

      const white = makeSolidPng(20, 20);
      const smallDiff = makeSolidPng(20, 20, [255, 255, 255, 255], (x, y) =>
        x < 4 && y < 4 ? [0, 0, 0, 255] : undefined,
      );
      const largeDiff = makeSolidPng(20, 20, [255, 255, 255, 255], (x, y) =>
        x < 10 && y < 10 ? [0, 0, 0, 255] : undefined,
      );

      const selection = {
        storyIds: [
          "direct--unchanged",
          "direct--small",
          "direct--large",
          "direct--new",
          "direct--failed-base",
          "direct--failed-head",
          "indirect--huge",
        ],
        selected: [
          {
            id: "direct--unchanged",
            title: "Direct",
            name: "Unchanged",
            storyFile: "a.stories.tsx",
            direct: true,
          },
          {
            id: "direct--small",
            title: "Direct",
            name: "Small",
            storyFile: "a.stories.tsx",
            direct: true,
          },
          {
            id: "direct--large",
            title: "Direct",
            name: "Large",
            storyFile: "a.stories.tsx",
            direct: true,
          },
          {
            id: "direct--new",
            title: "Direct",
            name: "New",
            storyFile: "a.stories.tsx",
            direct: true,
          },
          {
            id: "direct--failed-base",
            title: "Direct",
            name: "FailedBase",
            storyFile: "a.stories.tsx",
            direct: true,
          },
          {
            id: "direct--failed-head",
            title: "Direct",
            name: "FailedHead",
            storyFile: "a.stories.tsx",
            direct: true,
          },
          {
            id: "indirect--huge",
            title: "Indirect",
            name: "Huge",
            storyFile: "b.stories.tsx",
            direct: false,
          },
        ],
        affected: { storyFiles: 2, directStoryFiles: 1 },
        changedStoryFiles: [],
      };

      const capture = {
        baseAvailable: true,
        captures: [
          {
            storyId: "direct--unchanged",
            existsInBase: true,
            basePath: writePng("u-b.png", white),
            headPath: writePng("u-h.png", white),
          },
          {
            storyId: "direct--small",
            existsInBase: true,
            basePath: writePng("s-b.png", white),
            headPath: writePng("s-h.png", smallDiff),
          },
          {
            storyId: "direct--large",
            existsInBase: true,
            basePath: writePng("l-b.png", white),
            headPath: writePng("l-h.png", largeDiff),
          },
          {
            storyId: "direct--new",
            existsInBase: false,
            basePath: null,
            headPath: writePng("n-h.png", white),
          },
          {
            storyId: "direct--failed-base",
            existsInBase: true,
            basePath: null,
            headPath: writePng("fb-h.png", white),
            error: "base render timed out",
          },
          {
            storyId: "direct--failed-head",
            existsInBase: true,
            basePath: null,
            headPath: null,
            error: "head render failed",
          },
          {
            storyId: "indirect--huge",
            existsInBase: true,
            basePath: writePng("i-b.png", white),
            headPath: writePng("i-h.png", largeDiff),
          },
        ],
      };

      const diffDir = join(temp, "diffs");
      const evaluated = evaluateCapturedDiffs({ selection, capture, diffDir, maxDisplayed: 3 });

      expect(evaluated.checkedCount).toBe(5);
      expect(evaluated.unchangedCount).toBe(1);
      expect(evaluated.uncomparableCount).toBe(2);
      expect(evaluated.totalChanges).toBe(4);
      // Direct modified (largest first), then direct new; indirect capped out by maxDisplayed=3.
      expect(evaluated.displayed.map((item) => `${item.kind}:${item.story.id}`)).toEqual([
        "changed:direct--large",
        "changed:direct--small",
        "new:direct--new",
      ]);
      expect(existsSync(join(diffDir, "direct--large-diff.png"))).toBe(true);
      expect(existsSync(join(diffDir, "direct--unchanged-diff.png"))).toBe(false);

      // Verify diffPngFiles skips writing when identical.
      const noopPath = join(diffDir, "noop.png");
      expect(diffPngFiles(join(temp, "u-b.png"), join(temp, "u-h.png"), noopPath).changed).toBe(
        false,
      );
      expect(existsSync(noopPath)).toBe(false);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test("builds commit-pinned raw.githubusercontent.com URLs", () => {
    expect(
      buildScreenshotRawUrl({
        repo: "dmprav/merit",
        commitSha: "abc123",
        prNumber: 264,
        filename: "components-button--overview-after.png",
      }),
    ).toBe(
      "https://raw.githubusercontent.com/dmprav/merit/abc123/pr-264/components-button--overview-after.png",
    );
  });

  test("publishes squashed 1-commit orphan branch preserving sibling PRs and cleans up on close", () => {
    const temp = mkdtempSync(join(tmpdir(), "merit-shots-test-"));
    try {
      const bareRemote = join(temp, "remote.git");
      execFileSync("git", ["init", "--bare", "--quiet", bareRemote]);

      const shotA = join(temp, "a.png");
      const shotB = join(temp, "b.png");
      writeFileSync(shotA, "png-a");
      writeFileSync(shotB, "png-b");

      const first = publishScreenshotsToOrphanBranch({
        remoteUrl: bareRemote,
        prNumber: 10,
        files: [{ filename: "story-a.png", sourcePath: shotA }],
      });
      expect(first.commitSha).toMatch(/^[0-9a-f]{40}$/u);

      const second = publishScreenshotsToOrphanBranch({
        remoteUrl: bareRemote,
        prNumber: 20,
        files: [{ filename: "story-b.png", sourcePath: shotB }],
      });
      expect(second.commitSha).toMatch(/^[0-9a-f]{40}$/u);

      const commitCount = execFileSync(
        "git",
        ["rev-list", "--count", `refs/heads/${SCREENSHOT_BRANCH}`],
        { cwd: bareRemote, encoding: "utf8" },
      ).trim();
      expect(commitCount).toBe("1");

      const tree = execFileSync(
        "git",
        ["ls-tree", "-r", "--name-only", `refs/heads/${SCREENSHOT_BRANCH}`],
        { cwd: bareRemote, encoding: "utf8" },
      )
        .trim()
        .split(/\r?\n/)
        .sort();
      expect(tree).toEqual(["pr-10/story-a.png", "pr-20/story-b.png"]);

      expect(cleanupPrScreenshotsFromOrphanBranch({ remoteUrl: bareRemote, prNumber: 10 })).toEqual(
        { action: "updated" },
      );
      const remaining = execFileSync(
        "git",
        ["ls-tree", "-r", "--name-only", `refs/heads/${SCREENSHOT_BRANCH}`],
        { cwd: bareRemote, encoding: "utf8" },
      ).trim();
      expect(remaining).toBe("pr-20/story-b.png");

      expect(
        cleanupPrScreenshotsFromOrphanBranch({ remoteUrl: bareRemote, prNumber: 999 }),
      ).toEqual({ action: "noop" });

      expect(cleanupPrScreenshotsFromOrphanBranch({ remoteUrl: bareRemote, prNumber: 20 })).toEqual(
        { action: "deleted" },
      );
      const refs = execFileSync("git", ["for-each-ref"], {
        cwd: bareRemote,
        encoding: "utf8",
      }).trim();
      expect(refs).toBe("");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test("fails loudly on unreachable remotes instead of misclassifying as a missing branch", () => {
    const temp = mkdtempSync(join(tmpdir(), "merit-shots-err-"));
    try {
      const shot = join(temp, "a.png");
      writeFileSync(shot, "png-a");
      const missingRemote = join(temp, "does-not-exist.git");

      expect(() =>
        publishScreenshotsToOrphanBranch({
          remoteUrl: missingRemote,
          prNumber: 10,
          files: [{ filename: "a.png", sourcePath: shot }],
        }),
      ).toThrow(/Failed to push screenshots/);

      expect(() =>
        cleanupPrScreenshotsFromOrphanBranch({
          remoteUrl: missingRemote,
          prNumber: 10,
        }),
      ).toThrow(/Failed to clean screenshots/);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test("reads each command's flags strictly, with CI's environment as the fallback", () => {
    expect(parseSelectArgs([], {})).toEqual({
      baseRef: "origin/main",
      headRef: "HEAD",
      index: "tooling/storybook/dist/index.json",
      stats: "tooling/storybook/dist/preview-stats.json",
      maxStories: MAX_CANDIDATE_STORIES,
    });
    expect(
      parseSelectArgs(["--max", "3", "--stats", "s.json"], {
        PR_BASE_SHA: "base",
        PR_HEAD_SHA: "head",
      }),
    ).toMatchObject({ baseRef: "base", headRef: "head", stats: "s.json", maxStories: 3 });
    expect(parseSelectArgs([], { PR_BASE_SHA: "", PR_HEAD_SHA: "" })).toMatchObject({
      baseRef: "origin/main",
      headRef: "HEAD",
    });
    expect(() => parseSelectArgs(["--max", "3.5"], {})).toThrow("--max must be a whole number");

    const publishArgs = [
      "--capture",
      "c.json",
      "--selection",
      "s.json",
      "--out-manifest",
      "m.json",
    ];
    expect(
      parsePublishArgs(
        [
          ...publishArgs,
          "--base-index",
          "b.json",
          "--head-index",
          "h.json",
          "--fallback-reason",
          "lockfile",
        ],
        { PR_NUMBER: "12", GITHUB_REPOSITORY: "dmprav/merit" },
      ),
    ).toEqual({
      prNumber: 12,
      repo: "dmprav/merit",
      capture: "c.json",
      selection: "s.json",
      baseIndex: "b.json",
      headIndex: "h.json",
      fallbackReason: "lockfile",
      outManifest: "m.json",
    });
    expect(() => parsePublishArgs(publishArgs, { GITHUB_REPOSITORY: "dmprav/merit" })).toThrow(
      "publish requires --pr",
    );
    expect(() =>
      parsePublishArgs(["--capture", "c.json", "--out-manifest", "m.json", "--pr", "12"], {
        GITHUB_REPOSITORY: "dmprav/merit",
      }),
    ).toThrow("--selection");
    expect(() => parsePublishArgs([...publishArgs, "--omitted", "1"], {})).toThrow();

    expect(parseCleanupArgs([], { PR_NUMBER: "9" })).toBe(9);
    expect(parseCleanupArgs(["--pr", "10"], { PR_NUMBER: "9" })).toBe(10);
    expect(() => parseCleanupArgs([], {})).toThrow("cleanup requires --pr or PR_NUMBER.");
    expect(() => parseCleanupArgs(["--pr", "NaN"], {})).toThrow("--pr must be a whole number");
  });
});
