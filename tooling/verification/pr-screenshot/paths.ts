import { join } from "node:path";

export const sanitizeStoryStem = (storyId: string): string =>
  storyId
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "") || "story";

export const STORYBOOK_REL_DIR = "tooling/storybook";

/** Paths shared by capture and publication. Only the artifacts needed for publication are retained. */
export const prScreenshotCapturePaths = (dir: string) => ({
  capture: join(dir, "capture", "capture.json"),
  selection: join(dir, "selection.json"),
  baseIndex: join(dir, "base-index.json"),
  headIndex: join(dir, "head-index.json"),
  fallbackReasonFile: join(dir, "fallback-reason.txt"),
  outManifest: join(dir, "manifest.json"),
});
