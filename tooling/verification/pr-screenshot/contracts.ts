import { z } from "zod";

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
