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
import { MAX_CANDIDATE_STORIES, selectStoriesForPr, isStoryFile } from "./pr-screenshot/select.ts";
import { resolvePrRange, readChangedFiles } from "./verification-record.ts";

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

const DEFAULT_STORYBOOK_INDEX = "tooling/storybook/dist/index.json";
const DEFAULT_PREVIEW_STATS = "tooling/storybook/dist/preview-stats.json";

const SELECT_USAGE =
  "Usage: pr-screenshots.ts select [--base <ref>] [--head <ref>] [--index <path>] [--stats <path>] [--max <count>]";

/** Reads `select` flags strictly, falling back to the pull request refs CI sets. */
export const parseSelectArgs = (args: readonly string[], env: NodeJS.ProcessEnv = process.env) => {
  const { values } = parseCliArgs(args, {
    options: {
      base: { type: "string" },
      head: { type: "string" },
      index: { type: "string" },
      stats: { type: "string" },
      max: { type: "string" },
    },
    usage: SELECT_USAGE,
  });
  const { base, head } = resolvePrRange(env, values);
  return {
    baseRef: base,
    headRef: head,
    index: values.index ?? DEFAULT_STORYBOOK_INDEX,
    stats: values.stats ?? DEFAULT_PREVIEW_STATS,
    maxStories:
      values.max === undefined ? MAX_CANDIDATE_STORIES : parseWholeNumber(values.max, "--max"),
  };
};

export const selectPrStories = (
  repoRoot: string,
  { baseRef, headRef, index, stats, maxStories }: ReturnType<typeof parseSelectArgs>,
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
  "Usage: pr-screenshots.ts publish (--capture-dir <dir> | --capture <capture.json> --selection <selection.json> --out-manifest <path> [--base-index <path>] [--head-index <path>] [--fallback-reason <text>]) [--pr <number>] [--repo <owner/name>]";

/** Reads `publish` flags strictly; the pull request and repository may come from CI's environment. */
export const parsePublishArgs = (args: readonly string[], env: NodeJS.ProcessEnv = process.env) => {
  const { values } = parseCliArgs(args, {
    options: {
      pr: { type: "string" },
      repo: { type: "string" },
      "capture-dir": { type: "string" },
      capture: { type: "string" },
      selection: { type: "string" },
      "base-index": { type: "string" },
      "head-index": { type: "string" },
      "fallback-reason": { type: "string" },
      "out-manifest": { type: "string" },
    },
    usage: PUBLISH_USAGE,
  });
  const prNumber = readPrNumber(values.pr, env);
  const repo = values.repo ?? env.GITHUB_REPOSITORY ?? "";
  const { capture, selection, "out-manifest": outManifest, "capture-dir": captureDir } = values;
  if (!prNumber || !repo) {
    throw new Error(
      `publish requires --pr, --repo (or GITHUB_REPOSITORY), and the capture artifacts.\n${PUBLISH_USAGE}`,
    );
  }
  const baseIndex = values["base-index"];
  const headIndex = values["head-index"];
  const fallbackReason = values["fallback-reason"];
  if (captureDir) {
    if (
      [capture, selection, outManifest, baseIndex, headIndex, fallbackReason].some(
        (value) => value !== undefined,
      )
    ) {
      throw new Error(
        `--capture-dir cannot be combined with individual artifact flags.\n${PUBLISH_USAGE}`,
      );
    }
    return { prNumber, repo, ...prScreenshotCapturePaths(captureDir) };
  }
  if (!capture || !selection || !outManifest) {
    throw new Error(
      `publish requires --capture-dir or --capture, --selection, and --out-manifest.\n${PUBLISH_USAGE}`,
    );
  }
  return {
    prNumber,
    repo,
    capture,
    selection,
    baseIndex,
    headIndex,
    fallbackReason: fallbackReason?.trim() || undefined,
    outManifest,
  };
};

const readOptionalIndex = (
  repoRoot: string,
  flag: string | undefined,
): Record<string, StorybookIndexEntry> | undefined => {
  if (!flag) {
    return undefined;
  }
  const abs = resolve(repoRoot, flag);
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

  const reasonPath =
    "fallbackReasonFile" in options ? resolve(repoRoot, options.fallbackReasonFile) : undefined;
  publishHeadOnlyManifest({
    repoRoot,
    repo: options.repo,
    prNumber: options.prNumber,
    selection,
    capture,
    fallbackReason:
      reasonPath && existsSync(reasonPath)
        ? readFileSync(reasonPath, "utf8").trim()
        : options.fallbackReason,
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
  if (command === "select") {
    const selection = selectPrStories(REPO_ROOT, parseSelectArgs(rest));
    process.stdout.write(`${JSON.stringify(selection, null, 2)}\n`);
    return;
  }
  if (command === "publish") {
    runPublishCli(REPO_ROOT, rest);
    return;
  }
  if (command === "cleanup") {
    runCleanupCli(REPO_ROOT, rest);
    return;
  }
  throw new Error(`Unknown command "${command ?? ""}". Expected select, publish, or cleanup.`);
};

if (import.meta.main) {
  runCli();
}
