import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";

import { z } from "zod";

import { errorMessage, normalizeRepoPath, parseCliArgs, parseWholeNumber } from "../cli.ts";
import { runGit as runSharedGit } from "../git.ts";
import { REPO_ROOT } from "../paths.ts";
import { VISUAL_TARGETS } from "../visual-targets.ts";
import { diffPngFiles } from "./pr-screenshots-diff.ts";
import { readChangedFiles, resolvePrRange } from "./verification-record.ts";

const sanitizeStoryStem = (storyId: string): string =>
  storyId
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "") || "story";

export const SCREENSHOT_BRANCH = "ci/pr-screenshots";
export const MAX_CANDIDATE_STORIES = 40;
export const MAX_DISPLAYED_VISUAL_CHANGES = 6;

/** i18n barrel files that aggregate messages across views; do not fan out through them transitively. */
const isMessageAggregator = (path: string): boolean => /(?:^|\/)messages\.tsx$/u.test(path);

const VISUAL_TARGET_IDS = VISUAL_TARGETS.map((target) => target.id);
const BROAD_INDIRECT_THRESHOLD = 10;
const STORYBOOK_REL_DIR = "tooling/storybook";
const MAX_PUSH_RETRIES = 3;

export const storybookIndexEntrySchema = z.object({
  id: z.string().min(1),
  title: z.string().default(""),
  name: z.string().default(""),
  type: z.string().optional(),
  importPath: z.string().optional(),
});

export const storybookIndexSchema = z.object({
  entries: z.record(z.string(), storybookIndexEntrySchema),
});

export type StorybookIndexEntry = z.infer<typeof storybookIndexEntrySchema>;

/** How many story files a change affects, and how many of those it affects directly. */
export const affectedStoryFilesSchema = z.object({
  storyFiles: z.number().int().nonnegative(),
  directStoryFiles: z.number().int().nonnegative(),
});

export type AffectedStoryFiles = z.infer<typeof affectedStoryFilesSchema>;

const visualChangeBaseSchema = z.object({
  storyId: z.string().min(1),
  title: z.string(),
  name: z.string(),
  storyFile: z.string().min(1),
  direct: z.boolean(),
});

export const prVisualChangeSchema = z.discriminatedUnion("kind", [
  visualChangeBaseSchema.extend({
    kind: z.literal("changed"),
    changedRatio: z.number().min(0).max(1),
    dimensionChanged: z.boolean(),
    beforeUrl: z.string().url(),
    afterUrl: z.string().url(),
    diffUrl: z.string().url(),
  }),
  visualChangeBaseSchema.extend({
    kind: z.literal("new"),
    afterUrl: z.string().url(),
  }),
]);

export type PrVisualChange = z.infer<typeof prVisualChangeSchema>;

export const removedStorySchema = z.object({
  storyId: z.string().min(1),
  title: z.string(),
  name: z.string(),
  storyFile: z.string().min(1),
});

export type RemovedStory = z.infer<typeof removedStorySchema>;

export const prHeadScreenshotSchema = z.object({
  storyId: z.string().min(1),
  title: z.string(),
  name: z.string(),
  storyFile: z.string().min(1),
  url: z.string().url(),
});

export type PrHeadScreenshot = z.infer<typeof prHeadScreenshotSchema>;

export const prDiffManifestSchema = z.object({
  mode: z.literal("diff"),
  checkedCount: z.number().int().nonnegative(),
  unchangedCount: z.number().int().nonnegative(),
  uncomparableCount: z.number().int().nonnegative().default(0),
  totalChanges: z.number().int().nonnegative(),
  affected: affectedStoryFilesSchema,
  changes: z.array(prVisualChangeSchema),
  removed: z.array(removedStorySchema),
});

export const prHeadOnlyManifestSchema = z.object({
  mode: z.literal("head-only"),
  fallbackReason: z.string().optional(),
  checkedCount: z.number().int().nonnegative(),
  affected: affectedStoryFilesSchema,
  screenshots: z.array(prHeadScreenshotSchema),
});

export const prScreenshotManifestSchema = z.discriminatedUnion("mode", [
  prDiffManifestSchema,
  prHeadOnlyManifestSchema,
]);

export type PrDiffManifest = z.infer<typeof prDiffManifestSchema>;

export type PrHeadOnlyManifest = z.infer<typeof prHeadOnlyManifestSchema>;

export type PrScreenshotManifest = z.infer<typeof prScreenshotManifestSchema>;

/** The module list `storybook build --stats-json` writes to `preview-stats.json`. */
export const previewStatsSchema = z.object({
  modules: z.array(
    z.object({
      name: z.string(),
      reasons: z.array(z.object({ moduleName: z.string() })).default([]),
    }),
  ),
});

export type PreviewStats = z.infer<typeof previewStatsSchema>;

export const storyCaptureReportSchema = z.object({
  baseAvailable: z.boolean(),
  captures: z.array(
    z.object({
      storyId: z.string().min(1),
      existsInBase: z.boolean(),
      headPath: z.string().nullable(),
      basePath: z.string().nullable(),
      error: z.string().optional(),
    }),
  ),
});

export type StoryCaptureReport = z.infer<typeof storyCaptureReportSchema>;

/** Resolves a Storybook `index.json` `importPath` (relative to `tooling/storybook`) to a repo path. */
export const resolveStoryImportPath = (importPath: string): string =>
  normalizeRepoPath(posix.normalize(posix.join(STORYBOOK_REL_DIR, importPath)));

/** Stands for Storybook's project annotations: what `.storybook/preview` imports reaches every story. */
export const EVERY_STORY = "<every story>";

/**
 * Maps a `preview-stats.json` module name to a repository path. Returns `EVERY_STORY` for the
 * project annotations and null for installed packages and the builder's other virtual modules.
 */
export const resolveStatsModulePath = (name: string): string | null => {
  if (name.startsWith("/virtual:")) {
    return name.endsWith("/project-annotations.js") ? EVERY_STORY : null;
  }
  if (name.startsWith("\0") || name.includes("/node_modules/")) {
    return null;
  }
  return resolveStoryImportPath(name.replace(/\?.*$/u, ""));
};

/** Maps each module the Storybook preview bundles to the modules that import it. */
export const buildImporterGraph = (stats: PreviewStats): Map<string, Set<string>> => {
  const importers = new Map<string, Set<string>>();
  for (const module of stats.modules) {
    const path = resolveStatsModulePath(module.name);
    if (!path) {
      continue;
    }
    const set = importers.get(path) ?? new Set<string>();
    importers.set(path, set);
    for (const reason of module.reasons) {
      const importer = resolveStatsModulePath(reason.moduleName);
      if (importer && importer !== path) {
        set.add(importer);
      }
    }
  }
  return importers;
};

/** What `select` prints and `publish` reads: the candidate stories and affected file counts. */
export const prStorySelectionSchema = z.object({
  storyIds: z.array(z.string().min(1)),
  selected: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string(),
      name: z.string(),
      storyFile: z.string().min(1),
      direct: z.boolean(),
    }),
  ),
  affected: affectedStoryFilesSchema,
  changedStoryFiles: z.array(z.string().min(1)).default([]),
});

export type PrStorySelection = z.infer<typeof prStorySelectionSchema>;

export type SelectedStory = PrStorySelection["selected"][number];

type IndexedStory = Omit<SelectedStory, "direct">;

const isStoryFile = (path: string) => path.endsWith(".stories.tsx");

const isNonStoryTestFile = (path: string) =>
  /\.(?:test|spec|integration|eval)\.[cm]?[jt]sx?$/u.test(path);

const isColocatedMessageFile = (path: string) =>
  !isMessageAggregator(path) && /(?:^|\/)messages(?:\.[^/]+)?\.[cm]?[jt]sx?$/u.test(path);

/** Groups Storybook stories by the repository path of the file that defines them. */
const groupStoriesByFile = (
  indexEntries: Readonly<Record<string, StorybookIndexEntry>>,
): Map<string, IndexedStory[]> => {
  const storiesByFile = new Map<string, IndexedStory[]>();
  for (const entry of Object.values(indexEntries)) {
    if (entry.type !== "story" || !entry.importPath) {
      continue;
    }
    const storyFile = resolveStoryImportPath(entry.importPath);
    const list = storiesByFile.get(storyFile) ?? [];
    list.push({ id: entry.id, title: entry.title, name: entry.name, storyFile });
    storiesByFile.set(storyFile, list);
  }
  return storiesByFile;
};

/**
 * Adds sibling rendered modules in the same folder when a co-located `messages*.ts` file changes,
 * because capability copy files are wired through i18n barrels rather than directly imported by
 * their sibling views.
 */
const expandChangedSeeds = (
  changed: readonly string[],
  importers: ReadonlyMap<string, ReadonlySet<string>>,
): string[] => {
  const seeds = new Set(changed);
  const messageDirs = new Set(changed.filter(isColocatedMessageFile).map((p) => posix.dirname(p)));
  if (messageDirs.size === 0) {
    return [...seeds];
  }
  for (const modulePath of importers.keys()) {
    if (
      modulePath !== EVERY_STORY &&
      messageDirs.has(posix.dirname(modulePath)) &&
      !isColocatedMessageFile(modulePath) &&
      !isMessageAggregator(modulePath) &&
      !isNonStoryTestFile(modulePath)
    ) {
      seeds.add(modulePath);
    }
  }
  return [...seeds];
};

const expandFrontierStep = ({
  frontier,
  steps,
  distance,
  importers,
  directlyChanged,
}: {
  frontier: readonly string[];
  steps: number;
  distance: Map<string, number>;
  importers: ReadonlyMap<string, ReadonlySet<string>>;
  directlyChanged: ReadonlySet<string>;
}): string[] => {
  const next: string[] = [];
  for (const path of frontier) {
    for (const importer of importers.get(path) ?? []) {
      const blockedHub = isMessageAggregator(importer) && !directlyChanged.has(importer);
      if (blockedHub || distance.has(importer)) {
        continue;
      }
      distance.set(importer, steps);
      next.push(importer);
    }
  }
  return next;
};

/**
 * Counts the import steps from each module back to the nearest changed seed.
 * Stops transitive traversal at i18n message barrels unless the barrel itself changed.
 */
const importDistances = (
  seeds: readonly string[],
  importers: ReadonlyMap<string, ReadonlySet<string>>,
  directlyChanged: ReadonlySet<string>,
): Map<string, number> => {
  const distance = new Map(seeds.map((path) => [path, 0]));
  let frontier = [...seeds];
  for (let steps = 1; frontier.length > 0; steps += 1) {
    frontier = expandFrontierStep({ frontier, steps, distance, importers, directlyChanged });
  }
  return distance;
};

/**
 * Orders the story files a change reaches: nearest first, then those beside a changed module,
 * so a component's own story is not crowded out by screens that use it, then by path.
 */
const rankAffectedStoryFiles = (
  changed: readonly string[],
  storyFiles: readonly string[],
  importers: ReadonlyMap<string, ReadonlySet<string>>,
): {
  ranked: Array<{ storyFile: string; distance: number; explicitDistance: number }>;
  reachesEveryStory: boolean;
} => {
  const seeds = expandChangedSeeds(changed, importers);
  const distance = importDistances(seeds, importers, new Set(changed));
  // No story imports the preview, so stories it reaches sit one step beyond the annotations.
  const throughPreview = (distance.get(EVERY_STORY) ?? Infinity) + 1;
  // Only modules stories render count: a changed test or story says nothing about its neighbors.
  const rendered = seeds.filter((path) => importers.has(path) && !storyFiles.includes(path));
  const changedDirs = new Set(rendered.map((path) => posix.dirname(path)));

  const beside = (storyFile: string) => (changedDirs.has(posix.dirname(storyFile)) ? 0 : 1);

  const ranked = storyFiles
    .map((storyFile) => {
      const explicitDistance = distance.get(storyFile) ?? Infinity;
      return {
        storyFile,
        explicitDistance,
        distance: Math.min(explicitDistance, throughPreview),
      };
    })
    .filter((entry) => Number.isFinite(entry.distance))
    .sort(
      (a, b) =>
        a.distance - b.distance ||
        (a.explicitDistance === b.explicitDistance ? 0 : a.explicitDistance - b.explicitDistance) ||
        beside(a.storyFile) - beside(b.storyFile) ||
        a.storyFile.localeCompare(b.storyFile),
    );
  return { ranked, reachesEveryStory: Number.isFinite(throughPreview) };
};

/** Takes one story from each queue in turn until `max` are taken or every queue is empty. */
const takeRoundRobin = <T>(queues: readonly T[][], max: number): T[] => {
  const taken: T[] = [];
  const longest = Math.max(0, ...queues.map((queue) => queue.length));
  for (let round = 0; round < longest; round += 1) {
    for (const queue of queues) {
      const next = queue[round];
      if (next && taken.length < max) {
        taken.push(next);
      }
    }
  }
  return taken;
};

const takeCuratedIndirect = (
  indirectFiles: readonly string[],
  storiesByFile: ReadonlyMap<string, IndexedStory[]>,
  priorityStoryIds: readonly string[],
  seen: Set<string>,
  limit: number,
): SelectedStory[] => {
  const indirectById = new Map(
    indirectFiles
      .flatMap((file) => storiesByFile.get(file) ?? [])
      .map((story) => [story.id, story]),
  );
  const taken: SelectedStory[] = [];
  for (const id of priorityStoryIds) {
    const story = indirectById.get(id);
    if (!story || seen.has(story.id) || taken.length >= limit) {
      continue;
    }
    taken.push({ ...story, direct: false });
    seen.add(story.id);
  }
  return taken;
};

/** Picks curated visual baseline stories from `indirectStories` before general round-robin fill. */
const pickIndirectCandidates = ({
  indirectFiles,
  storiesByFile,
  priorityStoryIds,
  prioritizeCurated,
  alreadySelectedIds,
  limit,
}: {
  indirectFiles: readonly string[];
  storiesByFile: ReadonlyMap<string, IndexedStory[]>;
  priorityStoryIds: readonly string[];
  prioritizeCurated: boolean;
  alreadySelectedIds: ReadonlySet<string>;
  limit: number;
}): SelectedStory[] => {
  if (limit <= 0 || indirectFiles.length === 0) {
    return [];
  }
  const seen = new Set(alreadySelectedIds);
  const curated = prioritizeCurated
    ? takeCuratedIndirect(indirectFiles, storiesByFile, priorityStoryIds, seen, limit)
    : [];
  const remaining = limit - curated.length;
  if (remaining <= 0) {
    return curated;
  }
  const queues = indirectFiles.map((file) =>
    (storiesByFile.get(file) ?? []).filter((story) => !seen.has(story.id)),
  );
  const fill = takeRoundRobin(queues, remaining).map((story): SelectedStory => ({
    ...story,
    direct: false,
  }));
  return [...curated, ...fill];
};

/**
 * Selects candidate desktop Storybook stories to screen for visual diffs:
 * - Breaks transitive fan-out through i18n `messages.tsx` barrels while seeding sibling view modules
 *   when a co-located `messages*.ts` file changes.
 * - Takes all variants of the nearest story files first (direct imports `distance <= 1`, or the
 *   closest non-preview distance when a CSS module or capability entrypoint sits between the edited
 *   file and its owning story), then fills remaining candidate budget from indirect files—prioritizing
 *   curated `VISUAL_TARGETS` when a change reaches every story or fans out broadly.
 */
export const selectStoriesForPr = ({
  changedPaths,
  indexEntries,
  importers,
  maxStories = MAX_CANDIDATE_STORIES,
  priorityStoryIds = VISUAL_TARGET_IDS,
}: {
  changedPaths: readonly string[];
  indexEntries: Readonly<Record<string, StorybookIndexEntry>>;
  importers: ReadonlyMap<string, ReadonlySet<string>>;
  maxStories?: number;
  priorityStoryIds?: readonly string[];
}): { selected: SelectedStory[]; affected: AffectedStoryFiles } => {
  const changed = [...new Set(changedPaths.map(normalizeRepoPath).filter(Boolean))];
  const storiesByFile = groupStoriesByFile(indexEntries);
  const { ranked, reachesEveryStory } = rankAffectedStoryFiles(
    changed,
    [...storiesByFile.keys()],
    importers,
  );
  const directCount = ranked.filter((r) => r.explicitDistance <= 1).length;
  const nearestExplicit = Math.min(...ranked.map((r) => r.explicitDistance));
  // Use explicit import distance so local story tiers stay primary even when preview also changes.
  const primaryThreshold = Number.isFinite(nearestExplicit) ? Math.max(1, nearestExplicit) : 1;
  const primaryFiles = ranked
    .filter((r) => r.explicitDistance <= primaryThreshold)
    .map((r) => r.storyFile);
  const indirectFiles = ranked
    .filter((r) => r.explicitDistance > primaryThreshold)
    .map((r) => r.storyFile);

  const primarySelected = takeRoundRobin(
    primaryFiles.map((file) => storiesByFile.get(file) ?? []),
    maxStories,
  ).map((story): SelectedStory => ({ ...story, direct: true }));

  const indirectSelected = pickIndirectCandidates({
    indirectFiles,
    storiesByFile,
    priorityStoryIds,
    prioritizeCurated: reachesEveryStory || indirectFiles.length > BROAD_INDIRECT_THRESHOLD,
    alreadySelectedIds: new Set(primarySelected.map((story) => story.id)),
    limit: maxStories - primarySelected.length,
  });

  return {
    selected: [...primarySelected, ...indirectSelected],
    affected: {
      storyFiles: ranked.length,
      directStoryFiles: directCount,
    },
  };
};

/** Finds stories present in `baseIndexEntries` for changed story files that no longer exist in `headIndexEntries`. */
export const findRemovedStories = (
  changedStoryFiles: readonly string[],
  baseIndexEntries: Readonly<Record<string, StorybookIndexEntry>>,
  headIndexEntries: Readonly<Record<string, StorybookIndexEntry>>,
): RemovedStory[] => {
  if (changedStoryFiles.length === 0) {
    return [];
  }
  const changedSet = new Set(changedStoryFiles.map(normalizeRepoPath));
  const headStoryIds = new Set(
    Object.values(headIndexEntries)
      .filter((entry) => entry.type === "story")
      .map((entry) => entry.id),
  );
  const removed: RemovedStory[] = [];
  for (const entry of Object.values(baseIndexEntries)) {
    if (entry.type !== "story" || !entry.importPath || headStoryIds.has(entry.id)) {
      continue;
    }
    const storyFile = resolveStoryImportPath(entry.importPath);
    if (!changedSet.has(storyFile)) {
      continue;
    }
    removed.push({
      storyId: entry.id,
      title: entry.title || entry.id,
      name: entry.name || entry.id,
      storyFile,
    });
  }
  return removed.sort((a, b) => a.storyId.localeCompare(b.storyId));
};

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

export const buildScreenshotRawUrl = ({
  repo,
  commitSha,
  prNumber,
  filename,
}: {
  repo: string;
  commitSha: string;
  prNumber: number;
  filename: string;
}): string =>
  `https://raw.githubusercontent.com/${repo}/${commitSha}/pr-${prNumber}/${encodeURIComponent(filename)}`;

// Screenshot branches can hold many images, so git output may exceed Node's 1 MiB default.
const runGit = (
  cwd: string,
  args: readonly string[],
  options: Parameters<typeof runSharedGit>[2] = {},
) => runSharedGit(cwd, args, { maxBuffer: 32 * 1024 * 1024, ...options });

const tryGit = (
  cwd: string,
  args: readonly string[],
  extraEnv?: Readonly<Record<string, string>>,
): boolean => {
  try {
    runGit(cwd, args, { env: extraEnv });
    return true;
  } catch {
    return false;
  }
};

const createGitAuthEnv = (
  workDir: string,
  token: string | undefined,
): Record<string, string> | undefined => {
  if (!token) {
    return undefined;
  }
  const askpassPath = join(workDir, "git-askpass.sh");
  writeFileSync(
    askpassPath,
    '#!/bin/sh\ncase "$1" in\n  *Username*) printf "%s\\n" "x-access-token" ;;\n  *) printf "%s\\n" "$MERIT_GIT_TOKEN" ;;\nesac\n',
    "utf8",
  );
  chmodSync(askpassPath, 0o700);
  return {
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: askpassPath,
    MERIT_GIT_TOKEN: token,
  };
};

const configureBotGit = (cwd: string) => {
  runGit(cwd, ["config", "user.name", "github-actions[bot]"]);
  runGit(cwd, ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
};

const copyOtherPrDirs = (sourceDir: string, targetDir: string, excludeDirName: string) => {
  if (!existsSync(sourceDir)) {
    return;
  }
  for (const entry of readdirSync(sourceDir)) {
    if (entry === ".git" || entry === excludeDirName || !entry.startsWith("pr-")) {
      continue;
    }
    cpSync(join(sourceDir, entry), join(targetDir, entry), { recursive: true });
  }
};

/**
 * Inspects whether `branch` exists on `remoteUrl` using `git ls-remote`.
 * Throws on transport/auth errors instead of misclassifying them as a missing branch.
 */
const inspectRemoteBranchSha = (
  cwd: string,
  remoteUrl: string,
  branch: string,
  extraEnv?: Readonly<Record<string, string>>,
): string | null => {
  const output = runGit(cwd, ["ls-remote", "--heads", remoteUrl, `refs/heads/${branch}`], {
    env: extraEnv,
  });
  const firstLine = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) {
    return null;
  }
  const sha = firstLine.split(/\s+/u)[0] ?? "";
  if (!/^[0-9a-f]{40}$/iu.test(sha)) {
    throw new Error(`Unexpected ls-remote output for ${branch}: ${firstLine}`);
  }
  return sha;
};

/**
 * Runs `attempt` in a fresh temporary directory, up to MAX_PUSH_RETRIES times, until it returns.
 * An attempt throws when its leased push is rejected, so the next one re-reads the branch.
 */
const retryLeasedPush = <T>(
  tempPrefix: string,
  attempt: (workDir: string, attemptNumber: number) => T,
  failure: string,
): T => {
  let lastError: unknown;
  for (let attemptNumber = 1; attemptNumber <= MAX_PUSH_RETRIES; attemptNumber += 1) {
    const workDir = mkdtempSync(join(tmpdir(), tempPrefix));
    try {
      return attempt(workDir, attemptNumber);
    } catch (error) {
      lastError = error;
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }
  throw new Error(`${failure}: ${errorMessage(lastError)}`);
};

type RemoteBranch = {
  existingDir: string;
  remoteSha: string | null;
  authEnv: Record<string, string> | undefined;
};

/** Checks out the branch's current tip, when it exists, and returns its SHA for the push lease. */
const checkoutRemoteBranch = (
  workDir: string,
  remoteUrl: string,
  branch: string,
  token: string | undefined,
): RemoteBranch => {
  const existingDir = join(workDir, "existing");
  const authEnv = createGitAuthEnv(workDir, token);
  runGit(workDir, ["init", "--quiet", existingDir]);
  runGit(existingDir, ["remote", "add", "origin", remoteUrl]);

  const remoteSha = inspectRemoteBranchSha(existingDir, remoteUrl, branch, authEnv);
  if (remoteSha) {
    runGit(existingDir, ["fetch", "--depth=1", "origin", remoteSha], { env: authEnv });
    runGit(existingDir, ["checkout", "--quiet", "FETCH_HEAD"]);
  }
  return { existingDir, remoteSha, authEnv };
};

/** Starts a new orphan `branch` that carries over every other pull request's screenshots. */
const startOrphanBranch = (
  workDir: string,
  remoteUrl: string,
  branch: string,
  remote: RemoteBranch,
  prDirName: string,
): string => {
  const nextDir = join(workDir, "next");
  runGit(workDir, ["init", "--quiet", nextDir]);
  configureBotGit(nextDir);
  runGit(nextDir, ["remote", "add", "origin", remoteUrl]);
  runGit(nextDir, ["checkout", "--quiet", "--orphan", branch]);
  if (remote.remoteSha) {
    copyOtherPrDirs(remote.existingDir, nextDir, prDirName);
  }
  return nextDir;
};

const commitAll = (cwd: string, message: string) => {
  runGit(cwd, ["add", "."]);
  runGit(cwd, ["commit", "--quiet", "-m", message]);
};

/** Pushes `source` (empty to delete) to `branch` only if the branch still points at `remote.remoteSha`. */
const pushWithLease = (
  nextDir: string,
  branch: string,
  remote: RemoteBranch,
  source: "HEAD" | "",
): boolean =>
  tryGit(
    nextDir,
    [
      "push",
      `--force-with-lease=refs/heads/${branch}:${remote.remoteSha ?? ""}`,
      "origin",
      `${source}:refs/heads/${branch}`,
    ],
    remote.authEnv,
  );

/**
 * Publishes `pr-<prNumber>/*.png` to a single squashed orphan commit on `branch`
 * so PNG history never accumulates across pushes while preserving other open PRs' directories.
 * Uses `--force-with-lease` against the observed remote SHA so concurrent PR jobs retry cleanly.
 */
export const publishScreenshotsToOrphanBranch = ({
  remoteUrl,
  prNumber,
  files,
  branch = SCREENSHOT_BRANCH,
  token,
}: {
  remoteUrl: string;
  prNumber: number;
  files: ReadonlyArray<{ filename: string; sourcePath: string }>;
  branch?: string;
  token?: string;
}): { commitSha: string } => {
  const prDirName = `pr-${prNumber}`;
  return retryLeasedPush(
    "merit-pr-shots-",
    (workDir, attempt) => {
      const remote = checkoutRemoteBranch(workDir, remoteUrl, branch, token);
      const nextDir = startOrphanBranch(workDir, remoteUrl, branch, remote, prDirName);

      const targetPrDir = join(nextDir, prDirName);
      rmSync(targetPrDir, { recursive: true, force: true });
      for (const file of files) {
        cpSync(file.sourcePath, join(targetPrDir, file.filename), { force: true });
      }

      commitAll(nextDir, `chore(ci): update PR #${prNumber} screenshots`);
      const commitSha = runGit(nextDir, ["rev-parse", "HEAD"]).trim();
      if (pushWithLease(nextDir, branch, remote, "HEAD")) {
        return { commitSha };
      }
      throw new Error(`Leased push rejected for ${branch} (attempt ${attempt}).`);
    },
    `Failed to push screenshots to ${branch} after ${MAX_PUSH_RETRIES} attempts`,
  );
};

/**
 * Removes `pr-<prNumber>/` from the squashed orphan screenshot branch when a PR closes,
 * deleting the branch entirely if no open PR screenshot directories remain.
 * Uses `--force-with-lease` against the observed remote SHA so concurrent publishes are never clobbered.
 */
export const cleanupPrScreenshotsFromOrphanBranch = ({
  remoteUrl,
  prNumber,
  branch = SCREENSHOT_BRANCH,
  token,
}: {
  remoteUrl: string;
  prNumber: number;
  branch?: string;
  token?: string;
}): { action: "noop" | "updated" | "deleted" } => {
  const prDirName = `pr-${prNumber}`;
  return retryLeasedPush(
    "merit-pr-shots-clean-",
    (workDir, attempt): { action: "noop" | "updated" | "deleted" } => {
      const remote = checkoutRemoteBranch(workDir, remoteUrl, branch, token);
      if (!remote.remoteSha || !existsSync(join(remote.existingDir, prDirName))) {
        return { action: "noop" };
      }

      const nextDir = startOrphanBranch(workDir, remoteUrl, branch, remote, prDirName);
      const remaining = readdirSync(nextDir).filter((name) => name.startsWith("pr-"));
      if (remaining.length > 0) {
        commitAll(nextDir, `chore(ci): remove PR #${prNumber} screenshots`);
      }
      const action = remaining.length === 0 ? "deleted" : "updated";
      if (pushWithLease(nextDir, branch, remote, action === "deleted" ? "" : "HEAD")) {
        return { action };
      }
      throw new Error(`Leased cleanup push rejected for ${branch} (attempt ${attempt}).`);
    },
    `Failed to clean screenshots for PR #${prNumber} on ${branch}`,
  );
};

const resolveRemoteUrl = (repoRoot: string): string => {
  const repo = process.env.GITHUB_REPOSITORY;
  if (repo) {
    return `https://github.com/${repo}.git`;
  }
  return runGit(repoRoot, ["remote", "get-url", "origin"]).trim();
};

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

/** Paths shared by capture and publication. Only the artifacts needed for publication are retained. */
export const prScreenshotCapturePaths = (dir: string) => ({
  capture: join(dir, "capture", "capture.json"),
  selection: join(dir, "selection.json"),
  baseIndex: join(dir, "base-index.json"),
  headIndex: join(dir, "head-index.json"),
  fallbackReasonFile: join(dir, "fallback-reason.txt"),
  outManifest: join(dir, "manifest.json"),
});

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

const publishDiffManifest = ({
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

const publishHeadOnlyManifest = ({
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
