import { writeFileSync, existsSync } from "node:fs";

import {
  publishScreenshotsToOrphanBranch,
  resolveRemoteUrl,
  buildScreenshotRawUrl,
} from "./branch.ts";
import {
  type EvaluatedDiffItem,
  evaluateCapturedDiffs,
  MAX_DISPLAYED_VISUAL_CHANGES,
} from "./capture.ts";
import type {
  PrScreenshotManifest,
  PrVisualChange,
  PrStorySelection,
  StoryCaptureReport,
  StorybookIndexEntry,
  SelectedStory,
} from "./contracts.ts";
import { sanitizeStoryStem } from "./paths.ts";

const writeManifest = (path: string, manifest: PrScreenshotManifest) =>
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

type UploadFile = { filename: string; sourcePath: string };

type DiffUploadEntry = {
  item: EvaluatedDiffItem;
  beforeFilename?: string;
  afterFilename: string;
  diffFilename?: string;
};

const planDiffUploads = (
  displayed: readonly EvaluatedDiffItem[],
): { files: UploadFile[]; entries: DiffUploadEntry[] } => {
  const files: UploadFile[] = [];
  const entries: DiffUploadEntry[] = [];
  for (const item of displayed) {
    const stem = sanitizeStoryStem(item.story.id);
    const afterFilename = `${stem}-after.png`;
    files.push({ filename: afterFilename, sourcePath: item.afterPath });
    if (item.kind === "changed") {
      const beforeFilename = `${stem}-before.png`;
      const diffFilename = `${stem}-diff.png`;
      files.push({ filename: beforeFilename, sourcePath: item.beforePath });
      files.push({ filename: diffFilename, sourcePath: item.diffPath });
      entries.push({ item, beforeFilename, afterFilename, diffFilename });
    } else {
      entries.push({ item, afterFilename });
    }
  }
  return { files, entries };
};

const toVisualChange = (
  entry: DiffUploadEntry,
  urlFor: (filename: string) => string,
): PrVisualChange => {
  const { item } = entry;
  const common = {
    storyId: item.story.id,
    title: item.story.title || item.story.id,
    name: item.story.name || item.story.id,
    storyFile: item.story.storyFile,
    direct: item.story.direct,
  };
  if (item.kind === "changed" && entry.beforeFilename && entry.diffFilename) {
    return {
      ...common,
      kind: "changed",
      changedRatio: item.changedRatio,
      dimensionChanged: item.dimensionChanged,
      beforeUrl: urlFor(entry.beforeFilename),
      afterUrl: urlFor(entry.afterFilename),
      diffUrl: urlFor(entry.diffFilename),
    };
  }
  return { ...common, kind: "new", afterUrl: urlFor(entry.afterFilename) };
};

export const publishDiffManifest = ({
  repoRoot,
  repo,
  prNumber,
  selection,
  capture,
  baseIndexEntries,
  headIndexEntries,
  diffDir,
  outManifest,
}: {
  repoRoot: string;
  repo: string;
  prNumber: number;
  selection: PrStorySelection;
  capture: StoryCaptureReport;
  baseIndexEntries?: Readonly<Record<string, StorybookIndexEntry>>;
  headIndexEntries?: Readonly<Record<string, StorybookIndexEntry>>;
  diffDir: string;
  outManifest: string;
}) => {
  const evaluation = evaluateCapturedDiffs({
    selection,
    capture,
    diffDir,
    baseIndexEntries,
    headIndexEntries,
  });
  const baseFields = {
    mode: "diff" as const,
    checkedCount: evaluation.checkedCount,
    unchangedCount: evaluation.unchangedCount,
    uncomparableCount: evaluation.uncomparableCount,
    totalChanges: evaluation.totalChanges,
    affected: selection.affected,
    removed: evaluation.removed,
  };
  if (evaluation.displayed.length === 0) {
    writeManifest(outManifest, { ...baseFields, changes: [] });
    const uncomparableNote =
      evaluation.uncomparableCount > 0
        ? ` (${evaluation.uncomparableCount} could not be compared)`
        : "";
    process.stdout.write(
      `Checked ${evaluation.checkedCount} candidate story(s); no visual differences${uncomparableNote}.\n`,
    );
    return;
  }

  const { files, entries } = planDiffUploads(evaluation.displayed);
  const { commitSha } = publishScreenshotsToOrphanBranch({
    remoteUrl: resolveRemoteUrl(repoRoot),
    prNumber,
    files,
    token: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
  });

  const urlFor = (filename: string) =>
    buildScreenshotRawUrl({ repo, commitSha, prNumber, filename });

  const changes = entries.map((entry) => toVisualChange(entry, urlFor));

  writeManifest(outManifest, { ...baseFields, changes });
  process.stdout.write(
    `Published ${changes.length} visual change(s) (${evaluation.unchangedCount} unchanged omitted) at ${commitSha}.\n`,
  );
};

export const publishHeadOnlyManifest = ({
  repoRoot,
  repo,
  prNumber,
  selection,
  capture,
  fallbackReason,
  outManifest,
}: {
  repoRoot: string;
  repo: string;
  prNumber: number;
  selection: PrStorySelection;
  capture: StoryCaptureReport;
  fallbackReason?: string;
  outManifest: string;
}) => {
  const storyById = new Map(selection.selected.map((story) => [story.id, story]));
  const available: Array<{ story: SelectedStory; headPath: string; filename: string }> = [];
  for (const entry of capture.captures) {
    const story = storyById.get(entry.storyId);
    if (story && entry.headPath && existsSync(entry.headPath)) {
      available.push({
        story,
        headPath: entry.headPath,
        filename: `${sanitizeStoryStem(story.id)}-desktop.png`,
      });
    }
  }
  const displayed = available.slice(0, MAX_DISPLAYED_VISUAL_CHANGES);

  if (displayed.length === 0) {
    writeManifest(outManifest, {
      mode: "head-only",
      ...(fallbackReason ? { fallbackReason } : {}),
      checkedCount: 0,
      affected: selection.affected,
      screenshots: [],
    });
    return;
  }

  const { commitSha } = publishScreenshotsToOrphanBranch({
    remoteUrl: resolveRemoteUrl(repoRoot),
    prNumber,
    files: displayed.map(({ filename, headPath }) => ({ filename, sourcePath: headPath })),
    token: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
  });

  writeManifest(outManifest, {
    mode: "head-only",
    ...(fallbackReason ? { fallbackReason } : {}),
    checkedCount: available.length,
    affected: selection.affected,
    screenshots: displayed.map(({ story, filename }) => ({
      storyId: story.id,
      title: story.title || story.id,
      name: story.name || story.id,
      storyFile: story.storyFile,
      url: buildScreenshotRawUrl({ repo, commitSha, prNumber, filename }),
    })),
  });
  process.stdout.write(
    `Published ${displayed.length} head-only desktop screenshot(s) at ${commitSha}.\n`,
  );
};
