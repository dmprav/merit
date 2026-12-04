import { posix } from "node:path";

import { normalizeRepoPath } from "../../cli.ts";
import { VISUAL_TARGETS } from "../../visual-targets.ts";
import type {
  SelectedStory,
  StorybookIndexEntry,
  AffectedStoryFiles,
  RemovedStory,
} from "./contracts.ts";
import { resolveStoryImportPath, EVERY_STORY } from "./import-graph.ts";

export const MAX_CANDIDATE_STORIES = 40;

/** i18n barrel files that aggregate messages across views; do not fan out through them transitively. */
const isMessageAggregator = (path: string): boolean => /(?:^|\/)messages\.tsx$/u.test(path);

const VISUAL_TARGET_IDS = VISUAL_TARGETS.map((target) => target.id);
const BROAD_INDIRECT_THRESHOLD = 10;

type IndexedStory = Omit<SelectedStory, "direct">;

export const isStoryFile = (path: string) => path.endsWith(".stories.tsx");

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
