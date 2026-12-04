import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PNG } from "pngjs";
import { describe, expect, test } from "vite-plus/test";

import { diffPngBuffers, diffPngFiles } from "../pr-screenshots-diff.ts";
import { evaluateCapturedDiffs } from "./capture.ts";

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

describe("screenshot capture comparison", () => {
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
});
