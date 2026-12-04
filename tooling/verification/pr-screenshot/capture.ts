import { existsSync } from "node:fs";
import { join } from "node:path";

import { diffPngFiles } from "../pr-screenshots-diff.ts";
import type {
  SelectedStory,
  RemovedStory,
  StoryCaptureReport,
  PrStorySelection,
  StorybookIndexEntry,
} from "./contracts.ts";
import { sanitizeStoryStem } from "./paths.ts";
import { findRemovedStories } from "./select.ts";

export const MAX_DISPLAYED_VISUAL_CHANGES = 6;

export type EvaluatedDiffItem =
  | {
      kind: "changed";
      story: SelectedStory;
      changedRatio: number;
      dimensionChanged: boolean;
      beforePath: string;
      afterPath: string;
      diffPath: string;
    }
  | {
      kind: "new";
      story: SelectedStory;
      afterPath: string;
    };

export type DiffEvaluation = {
  checkedCount: number;
  unchangedCount: number;
  uncomparableCount: number;
  totalChanges: number;
  displayed: EvaluatedDiffItem[];
  removed: RemovedStory[];
};

const compareEvaluatedItems = (a: EvaluatedDiffItem, b: EvaluatedDiffItem): number => {
  if (a.story.direct !== b.story.direct) {
    return a.story.direct ? -1 : 1;
  }
  if (a.kind !== b.kind) {
    return a.kind === "changed" ? -1 : 1;
  }
  if (a.kind === "changed" && b.kind === "changed" && a.changedRatio !== b.changedRatio) {
    return b.changedRatio - a.changedRatio;
  }
  return a.story.id.localeCompare(b.story.id);
};

type StoryDiffOutcome =
  | { kind: "uncomparable" }
  | { kind: "unchanged" }
  | { kind: "item"; item: EvaluatedDiffItem };

const evaluateStoryCapture = (
  story: SelectedStory,
  entry: StoryCaptureReport["captures"][number] | undefined,
  diffDir: string,
): StoryDiffOutcome => {
  if (!entry || !entry.headPath || !existsSync(entry.headPath)) {
    return { kind: "uncomparable" };
  }
  if (!entry.existsInBase) {
    return { kind: "item", item: { kind: "new", story, afterPath: entry.headPath } };
  }
  if (!entry.basePath || !existsSync(entry.basePath)) {
    return { kind: "uncomparable" };
  }
  const diffPath = join(diffDir, `${sanitizeStoryStem(story.id)}-diff.png`);
  const diff = diffPngFiles(entry.basePath, entry.headPath, diffPath);
  if (!diff.changed) {
    return { kind: "unchanged" };
  }
  return {
    kind: "item",
    item: {
      kind: "changed",
      story,
      changedRatio: diff.changedRatio,
      dimensionChanged: diff.dimensionChanged,
      beforePath: entry.basePath,
      afterPath: entry.headPath,
      diffPath,
    },
  };
};

/** Diffs captured base/head screenshots, drops pixel-identical stories, and ranks the top changes. */
export const evaluateCapturedDiffs = ({
  selection,
  capture,
  diffDir,
  baseIndexEntries,
  headIndexEntries,
  maxDisplayed = MAX_DISPLAYED_VISUAL_CHANGES,
}: {
  selection: PrStorySelection;
  capture: StoryCaptureReport;
  diffDir: string;
  baseIndexEntries?: Readonly<Record<string, StorybookIndexEntry>>;
  headIndexEntries?: Readonly<Record<string, StorybookIndexEntry>>;
  maxDisplayed?: number;
}): DiffEvaluation => {
  const captureById = new Map(capture.captures.map((entry) => [entry.storyId, entry]));
  const items: EvaluatedDiffItem[] = [];
  let checkedCount = 0;
  let unchangedCount = 0;
  let uncomparableCount = 0;

  for (const story of selection.selected) {
    const outcome = evaluateStoryCapture(story, captureById.get(story.id), diffDir);
    if (outcome.kind === "uncomparable") {
      uncomparableCount += 1;
      continue;
    }
    checkedCount += 1;
    if (outcome.kind === "unchanged") {
      unchangedCount += 1;
    } else {
      items.push(outcome.item);
    }
  }

  items.sort(compareEvaluatedItems);
  const removed =
    baseIndexEntries && headIndexEntries
      ? findRemovedStories(selection.changedStoryFiles, baseIndexEntries, headIndexEntries)
      : [];

  return {
    checkedCount,
    unchangedCount,
    uncomparableCount,
    totalChanges: items.length,
    displayed: items.slice(0, maxDisplayed),
    removed,
  };
};
