import { readFileSync, existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";

import { parseCliArgs, parseWholeNumber } from "../cli.ts";
import { REPO_ROOT } from "../paths.ts";
import {
  runGit,
  resolveRemoteUrl,
  cleanupPrScreenshotsFromOrphanBranch,
} from "./pr-screenshot/branch.ts";
import {
  type PrStorySelection,
  storybookIndexSchema,
  previewStatsSchema,
  type StorybookIndexEntry,
  prStorySelectionSchema,
  storyCaptureReportSchema,
} from "./pr-screenshot/contracts.ts";
import { buildImporterGraph } from "./pr-screenshot/import-graph.ts";
import { prScreenshotCapturePaths } from "./pr-screenshot/paths.ts";
import { publishDiffManifest, publishHeadOnlyManifest } from "./pr-screenshot/publish.ts";
import { selectStoriesForPr, isStoryFile } from "./pr-screenshot/select.ts";
import { readChangedFiles } from "./verification-record.ts";

export { prScreenshotCapturePaths } from "./pr-screenshot/paths.ts";
export {
  SCREENSHOT_BRANCH,
  buildScreenshotRawUrl,
  publishScreenshotsToOrphanBranch,
  cleanupPrScreenshotsFromOrphanBranch,
} from "./pr-screenshot/branch.ts";
export {
  MAX_CANDIDATE_STORIES,
  selectStoriesForPr,
  findRemovedStories,
} from "./pr-screenshot/select.ts";
export {
  MAX_DISPLAYED_VISUAL_CHANGES,
  type EvaluatedDiffItem,
  type DiffEvaluation,
  evaluateCapturedDiffs,
} from "./pr-screenshot/capture.ts";
export {
  storybookIndexEntrySchema,
  storybookIndexSchema,
  type StorybookIndexEntry,
  affectedStoryFilesSchema,
  type AffectedStoryFiles,
  prVisualChangeSchema,
  type PrVisualChange,
  removedStorySchema,
  type RemovedStory,
  prHeadScreenshotSchema,
  type PrHeadScreenshot,
  prDiffManifestSchema,
  prHeadOnlyManifestSchema,
  prScreenshotManifestSchema,
  type PrDiffManifest,
  type PrHeadOnlyManifest,
  type PrScreenshotManifest,
  previewStatsSchema,
  type PreviewStats,
  storyCaptureReportSchema,
  type StoryCaptureReport,
  prStorySelectionSchema,
  type PrStorySelection,
  type SelectedStory,
} from "./pr-screenshot/contracts.ts";
export {
  resolveStoryImportPath,
  EVERY_STORY,
  resolveStatsModulePath,
  buildImporterGraph,
} from "./pr-screenshot/import-graph.ts";

type SelectPrStoriesOptions = {
  baseRef: string;
  headRef: string;
  index: string;
  stats: string;
  maxStories: number;
};

export const selectPrStories = (
  repoRoot: string,
  { baseRef, headRef, index, stats, maxStories }: SelectPrStoriesOptions,
): PrStorySelection => {
  const indexPath = resolve(repoRoot, index);
  const statsPath = resolve(repoRoot, stats);

  const mergeBase = runGit(repoRoot, ["merge-base", baseRef, headRef]).trim();
  const changedFiles = readChangedFiles(repoRoot, `${mergeBase}...${headRef}`);
  const parsedIndex = storybookIndexSchema.parse(JSON.parse(readFileSync(indexPath, "utf8")));
  const parsedStats = previewStatsSchema.parse(JSON.parse(readFileSync(statsPath, "utf8")));
  const result = selectStoriesForPr({
    changedPaths: changedFiles.filter((f) => f.status !== "deleted").map((f) => f.path),
    indexEntries: parsedIndex.entries,
    importers: buildImporterGraph(parsedStats),
    maxStories,
  });

  return {
    storyIds: result.selected.map((story) => story.id),
    ...result,
    changedStoryFiles: [...new Set(changedFiles.map((f) => f.path).filter(isStoryFile))].sort(),
  };
};

/** Reads a pull request number from `--pr` or `PR_NUMBER`, rejecting malformed values. */
const readPrNumber = (flag: string | undefined, env: NodeJS.ProcessEnv): number | undefined => {
  const raw = flag ?? env.PR_NUMBER;
  return raw ? parseWholeNumber(raw, flag === undefined ? "PR_NUMBER" : "--pr") : undefined;
};

const PUBLISH_USAGE =
  "Usage: pr-screenshots.ts publish --capture-dir <dir> [--pr <number>] [--repo <owner/name>]";

/** Reads `publish` flags strictly; the pull request and repository may come from CI's environment. */
export const parsePublishArgs = (args: readonly string[], env: NodeJS.ProcessEnv = process.env) => {
  const { values } = parseCliArgs(args, {
    options: {
      pr: { type: "string" },
      repo: { type: "string" },
      "capture-dir": { type: "string" },
    },
    usage: PUBLISH_USAGE,
  });
  const prNumber = readPrNumber(values.pr, env);
  const repo = values.repo ?? env.GITHUB_REPOSITORY ?? "";
  const captureDir = values["capture-dir"];
  if (!prNumber || !repo || !captureDir) {
    throw new Error(
      `publish requires --pr, --repo (or PR_NUMBER, GITHUB_REPOSITORY), and --capture-dir.\n${PUBLISH_USAGE}`,
    );
  }
  return { prNumber, repo, ...prScreenshotCapturePaths(captureDir) };
};

const readOptionalIndex = (
  repoRoot: string,
  indexPath: string,
): Record<string, StorybookIndexEntry> | undefined => {
  const abs = resolve(repoRoot, indexPath);
  if (!existsSync(abs)) {
    return undefined;
  }
  return storybookIndexSchema.parse(JSON.parse(readFileSync(abs, "utf8"))).entries;
};

const runPublishCli = (repoRoot: string, args: readonly string[]) => {
  const options = parsePublishArgs(args);
  const capturePath = resolve(repoRoot, options.capture);
  const selection = prStorySelectionSchema.parse(
    JSON.parse(readFileSync(resolve(repoRoot, options.selection), "utf8")),
  );
  const capture = storyCaptureReportSchema.parse(JSON.parse(readFileSync(capturePath, "utf8")));
  const outManifest = resolve(repoRoot, options.outManifest);

  if (capture.baseAvailable) {
    publishDiffManifest({
      repoRoot,
      repo: options.repo,
      prNumber: options.prNumber,
      selection,
      capture,
      baseIndexEntries: readOptionalIndex(repoRoot, options.baseIndex),
      headIndexEntries: readOptionalIndex(repoRoot, options.headIndex),
      diffDir: join(dirname(capturePath), "diffs"),
      outManifest,
    });
    return;
  }

  const reasonPath = resolve(repoRoot, options.fallbackReasonFile);
  publishHeadOnlyManifest({
    repoRoot,
    repo: options.repo,
    prNumber: options.prNumber,
    selection,
    capture,
    fallbackReason: existsSync(reasonPath) ? readFileSync(reasonPath, "utf8").trim() : undefined,
    outManifest,
  });
};

const CLEANUP_USAGE = "Usage: pr-screenshots.ts cleanup [--pr <number>]";

/** Reads the `cleanup` pull request number from `--pr` or `PR_NUMBER`. */
export const parseCleanupArgs = (
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): number => {
  const { values } = parseCliArgs(args, {
    options: { pr: { type: "string" } },
    usage: CLEANUP_USAGE,
  });
  const prNumber = readPrNumber(values.pr, env);
  if (!prNumber) {
    throw new Error(`cleanup requires --pr or PR_NUMBER.\n${CLEANUP_USAGE}`);
  }
  return prNumber;
};

const runCleanupCli = (repoRoot: string, args: readonly string[]) => {
  const prNumber = parseCleanupArgs(args);
  const remoteUrl = resolveRemoteUrl(repoRoot);
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  const result = cleanupPrScreenshotsFromOrphanBranch({ remoteUrl, prNumber, token });
  process.stdout.write(`Screenshot cleanup for PR #${prNumber}: ${result.action}.\n`);
};

const runCli = () => {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "publish") {
    runPublishCli(REPO_ROOT, rest);
    return;
  }
  if (command === "cleanup") {
    runCleanupCli(REPO_ROOT, rest);
    return;
  }
  throw new Error(`Unknown command "${command ?? ""}". Expected publish or cleanup.`);
};

if (import.meta.main) {
  runCli();
}
