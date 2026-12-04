import { describe, expect, test } from "vite-plus/test";

import { previewStatsSchema } from "./contracts.ts";
import { previewStats } from "./fixtures/preview-stats.ts";
import { buildImporterGraph } from "./import-graph.ts";
import { findRemovedStories, selectStoriesForPr } from "./select.ts";

describe("screenshot story selection", () => {
  const story = (id: string, importPath: string, type = "story") => ({
    id,
    title: id.split("--")[0] ?? id,
    name: id.split("--")[1] ?? id,
    type,
    importPath: `../../${importPath}`,
  });

  const indexEntries = Object.fromEntries(
    [
      story("button--docs", "foundation/ui/src/button/button.stories.tsx", "docs"),
      story("button--overview", "foundation/ui/src/button/button.stories.tsx"),
      story("button--disabled", "foundation/ui/src/button/button.stories.tsx"),
      story("dialog--default", "foundation/ui/src/dialog/dialog.stories.tsx"),
      story("dialog--long", "foundation/ui/src/dialog/dialog.stories.tsx"),
      story("editor--empty", "capabilities/grantmaking/web/src/views/editor.stories.tsx"),
      story("history--three", "capabilities/grantmaking/web/src/views/history.stories.tsx"),
      story("ai-review--running", "interfaces/product/src/features/reviews/ai-review.stories.tsx"),
      story("ai-review--failed", "interfaces/product/src/features/reviews/ai-review.stories.tsx"),
    ].map((entry) => [entry.id, entry]),
  );

  const importers = buildImporterGraph(previewStatsSchema.parse(previewStats));

  const select = (
    changedPaths: string[],
    maxStories?: number,
    priorityStoryIds: readonly string[] = [],
  ) => selectStoriesForPr({ changedPaths, indexEntries, importers, maxStories, priorityStoryIds });

  test("screens all variants of the nearest story tier before indirect files", () => {
    const result = select(["foundation/ui/src/button/button.module.css"], 4);

    // button.stories imports button.tsx (nearest non-preview distance 2), so all of its variants
    // come first as primary candidates; dialog.stories and editor.stories follow at distance 3.
    expect(result.selected.map((s) => ({ id: s.id, direct: s.direct }))).toEqual([
      { id: "button--overview", direct: true },
      { id: "button--disabled", direct: true },
      { id: "editor--empty", direct: false },
      { id: "dialog--default", direct: false },
    ]);
    expect(result.affected).toEqual({ storyFiles: 3, directStoryFiles: 0 });
  });

  test("selects all variants of directly affected files ahead of indirect stories", () => {
    const result = select([
      "foundation/ui/src/button/button.tsx",
      "foundation/ui/src/dialog/dialog.stories.tsx",
    ]);

    // dialog.stories (distance 0) and button.stories (distance 1) are direct; editor.stories is indirect.
    expect(result.selected.map((s) => ({ id: s.id, direct: s.direct }))).toEqual([
      { id: "dialog--default", direct: true },
      { id: "button--overview", direct: true },
      { id: "dialog--long", direct: true },
      { id: "button--disabled", direct: true },
      { id: "editor--empty", direct: false },
    ]);
    expect(result.affected).toEqual({ storyFiles: 3, directStoryFiles: 2 });
  });

  test("avoids global message barrel fan-out and seeds sibling views for co-located copy edits", () => {
    const result = select(["capabilities/reviews/web/src/views/ai-review/messages.en.ts"]);

    // Sibling ai-review-content.tsx reaches ai-review.stories directly (all variants),
    // while interfaces/product/src/app/messages.tsx does not fan out to editor/history stories.
    expect(result.selected.map((s) => ({ id: s.id, direct: s.direct }))).toEqual([
      { id: "ai-review--running", direct: true },
      { id: "ai-review--failed", direct: true },
    ]);
    expect(result.affected).toEqual({ storyFiles: 1, directStoryFiles: 1 });
  });

  test("still traverses global message aggregators when the aggregator file itself changes", () => {
    const result = select(["interfaces/product/src/app/messages.tsx"]);

    expect(result.affected).toEqual({ storyFiles: 3, directStoryFiles: 3 });
    expect(result.selected.map((s) => s.id)).toContain("editor--empty");
    expect(result.selected.map((s) => s.id)).toContain("history--three");
    expect(result.selected.map((s) => s.id)).toContain("ai-review--running");
  });

  test("puts a story beside a changed module ahead of other story files at the same distance", () => {
    const result = select([
      "foundation/ui/src/dialog/dialog.tsx",
      "capabilities/decisions/web/src/views/decision-editor.tsx",
    ]);

    // Both story files import a changed module; editor.stories would sort first by path.
    expect(result.selected.map((s) => s.id)).toEqual([
      "dialog--default",
      "editor--empty",
      "dialog--long",
    ]);
  });

  test("prioritizes curated visual targets when a change reaches every story", () => {
    const result = select(["foundation/ui/src/tokens.css"], 4, [
      "dialog--long",
      "button--disabled",
    ]);

    expect(result.selected.map((s) => s.id)).toEqual([
      "dialog--long",
      "button--disabled",
      "editor--empty",
      "history--three",
    ]);
    expect(result.affected).toEqual({ storyFiles: 5, directStoryFiles: 0 });
  });

  test("does not seed an unchanged sibling messages.tsx aggregator next to a colocated copy edit", () => {
    const importersWithColocatedAggregator = new Map(importers);
    importersWithColocatedAggregator.set(
      "capabilities/reviews/web/src/views/ai-review/messages.tsx",
      new Set(["capabilities/grantmaking/web/src/views/history.stories.tsx"]),
    );
    const result = selectStoriesForPr({
      changedPaths: ["capabilities/reviews/web/src/views/ai-review/messages.en.ts"],
      indexEntries,
      importers: importersWithColocatedAggregator,
      priorityStoryIds: [],
    });

    expect(result.selected.map((s) => s.id)).toEqual(["ai-review--running", "ai-review--failed"]);
    expect(result.selected.map((s) => s.id)).not.toContain("history--three");
  });

  test("preserves local primary story tier when preview also changes at the same distance", () => {
    const result = select(
      ["foundation/ui/src/button/button.module.css", "tooling/storybook/.storybook/preview.tsx"],
      4,
      ["history--three", "dialog--long"],
    );

    // button.stories is explicitly 2 steps from button.module.css while preview puts every story
    // at distance 2; button variants stay primary ahead of curated preview-only stories.
    expect(result.selected.map((s) => ({ id: s.id, direct: s.direct }))).toEqual([
      { id: "button--overview", direct: true },
      { id: "button--disabled", direct: true },
      { id: "history--three", direct: false },
      { id: "dialog--long", direct: false },
    ]);
  });

  test("counts no story file as direct when the Storybook preview itself changes", () => {
    const result = select(["tooling/storybook/.storybook/preview.tsx"], 1);

    expect(result.selected.map((s) => s.id)).toEqual(["editor--empty"]);
    expect(result.affected).toEqual({ storyFiles: 5, directStoryFiles: 0 });
  });

  test("selects a changed story file first even when the stats do not list it", () => {
    const newStory = story("banner--default", "foundation/ui/src/banner/banner.stories.tsx");
    const result = selectStoriesForPr({
      changedPaths: [
        "foundation/ui/src/banner/banner.stories.tsx",
        "capabilities/decisions/web/src/views/decision-editor.tsx",
      ],
      indexEntries: { ...indexEntries, [newStory.id]: newStory },
      importers,
      priorityStoryIds: [],
    });

    expect(result.selected.map((s) => s.id)).toEqual(["banner--default", "editor--empty"]);
    expect(result.affected).toEqual({ storyFiles: 2, directStoryFiles: 2 });
  });

  test("selects nothing for changes no story bundles, such as tests, server code, and docs", () => {
    expect(
      select([
        "capabilities/decisions/web/src/views/decision-editor.test.tsx",
        "interfaces/product/src/features/grantmaking/data/server/recommendations.functions.ts",
        "docs/README.md",
      ]),
    ).toEqual({ selected: [], affected: { storyFiles: 0, directStoryFiles: 0 } });
  });

  test("finds removed stories only for changed story files", () => {
    const baseEntries = {
      ...indexEntries,
      "dialog--legacy": story("dialog--legacy", "foundation/ui/src/dialog/dialog.stories.tsx"),
      "history--old": story(
        "history--old",
        "capabilities/grantmaking/web/src/views/history.stories.tsx",
      ),
    };

    expect(
      findRemovedStories(
        ["foundation/ui/src/dialog/dialog.stories.tsx"],
        baseEntries,
        indexEntries,
      ),
    ).toEqual([
      {
        storyId: "dialog--legacy",
        title: "dialog",
        name: "legacy",
        storyFile: "foundation/ui/src/dialog/dialog.stories.tsx",
      },
    ]);
  });
});
