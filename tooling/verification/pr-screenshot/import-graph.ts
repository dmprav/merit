import { posix } from "node:path";

import { normalizeRepoPath } from "../../cli.ts";
import type { PreviewStats } from "./contracts.ts";
import { STORYBOOK_REL_DIR } from "./paths.ts";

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
