import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

const DIFF_THRESHOLD = 0.1;
const UNCHANGED_ALPHA = 0.2;
const DIFF_COLOR_ADDED: [number, number, number] = [220, 38, 38];
const DIFF_COLOR_REMOVED: [number, number, number] = [37, 99, 235];

export type PngDimensions = {
  width: number;
  height: number;
};

export type PngDiffResult = {
  changed: boolean;
  diffPixels: number;
  totalPixels: number;
  changedRatio: number;
  dimensionChanged: boolean;
  baseSize: PngDimensions;
  headSize: PngDimensions;
};

/** Copies `image` into the top-left of a `width x height` transparent RGBA buffer when sizes differ. */
const padToCanvas = (image: PNG, width: number, height: number): Buffer => {
  if (image.width === width && image.height === height) {
    return image.data;
  }
  const canvas = Buffer.alloc(width * height * 4);
  const rowBytes = image.width * 4;
  for (let y = 0; y < image.height; y += 1) {
    const srcStart = y * rowBytes;
    const dstStart = y * width * 4;
    image.data.copy(canvas, dstStart, srcStart, srcStart + rowBytes);
  }
  return canvas;
};

/** Counts and paints out-of-bounds pixels when base and head have different dimensions. */
const highlightDimensionDelta = (
  diffData: Buffer,
  width: number,
  height: number,
  baseSize: PngDimensions,
  headSize: PngDimensions,
): number => {
  let extraPixels = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inBase = x < baseSize.width && y < baseSize.height;
      const inHead = x < headSize.width && y < headSize.height;
      if (inBase === inHead) {
        continue;
      }
      const offset = (y * width + x) * 4;
      const [r, g, b] = inHead ? DIFF_COLOR_ADDED : DIFF_COLOR_REMOVED;
      diffData[offset] = r;
      diffData[offset + 1] = g;
      diffData[offset + 2] = b;
      diffData[offset + 3] = 255;
      extraPixels += 1;
    }
  }
  return extraPixels;
};

/**
 * Compares two PNG buffers with anti-aliasing tolerance and produces a highlighted diff PNG
 * whenever any pixel or image dimension changed.
 */
export const diffPngBuffers = (
  baseBuffer: Buffer,
  headBuffer: Buffer,
): { result: PngDiffResult; diffBuffer: Buffer | null } => {
  const base = PNG.sync.read(baseBuffer);
  const head = PNG.sync.read(headBuffer);
  const width = Math.max(base.width, head.width);
  const height = Math.max(base.height, head.height);
  const baseSize = { width: base.width, height: base.height };
  const headSize = { width: head.width, height: head.height };
  const dimensionChanged = base.width !== head.width || base.height !== head.height;

  const baseData = padToCanvas(base, width, height);
  const headData = padToCanvas(head, width, height);
  const diff = new PNG({ width, height });

  let diffPixels = pixelmatch(baseData, headData, diff.data, width, height, {
    threshold: DIFF_THRESHOLD,
    includeAA: false,
    alpha: UNCHANGED_ALPHA,
    diffColor: DIFF_COLOR_ADDED,
    diffColorAlt: DIFF_COLOR_REMOVED,
  });

  if (dimensionChanged) {
    // Re-count the overlapping area cleanly and count every out-of-bounds pixel once.
    const overlapW = Math.min(base.width, head.width);
    const overlapH = Math.min(base.height, head.height);
    const overlapDiff =
      overlapW > 0 && overlapH > 0
        ? pixelmatch(
            cropTopLeft(base, overlapW, overlapH),
            cropTopLeft(head, overlapW, overlapH),
            null,
            overlapW,
            overlapH,
            { threshold: DIFF_THRESHOLD, includeAA: false },
          )
        : 0;
    const extraPixels = highlightDimensionDelta(diff.data, width, height, baseSize, headSize);
    diffPixels = overlapDiff + extraPixels;
  }

  const totalPixels = width * height;
  const changed = diffPixels > 0 || dimensionChanged;
  const result: PngDiffResult = {
    changed,
    diffPixels,
    totalPixels,
    changedRatio: totalPixels > 0 ? diffPixels / totalPixels : 0,
    dimensionChanged,
    baseSize,
    headSize,
  };

  return { result, diffBuffer: changed ? PNG.sync.write(diff) : null };
};

const cropTopLeft = (image: PNG, width: number, height: number): Buffer => {
  if (image.width === width && image.height === height) {
    return image.data;
  }
  const cropped = Buffer.alloc(width * height * 4);
  const rowBytes = width * 4;
  for (let y = 0; y < height; y += 1) {
    const srcStart = y * image.width * 4;
    const dstStart = y * rowBytes;
    image.data.copy(cropped, dstStart, srcStart, srcStart + rowBytes);
  }
  return cropped;
};

/** Diffs two PNG files on disk and writes the diff PNG to `diffOutPath` when changed. */
export const diffPngFiles = (
  basePath: string,
  headPath: string,
  diffOutPath: string,
): PngDiffResult => {
  const { result, diffBuffer } = diffPngBuffers(readFileSync(basePath), readFileSync(headPath));
  if (diffBuffer) {
    mkdirSync(dirname(diffOutPath), { recursive: true });
    writeFileSync(diffOutPath, diffBuffer);
  }
  return result;
};
