import { describe, expect, test } from "vite-plus/test";

import { previewStatsSchema } from "./contracts.ts";
import { previewStats } from "./fixtures/preview-stats.ts";
import {
  EVERY_STORY,
  buildImporterGraph,
  resolveStatsModulePath,
  resolveStoryImportPath,
} from "./import-graph.ts";

describe("screenshot importer graph", () => {
  test("resolves Storybook importPath values relative to tooling/storybook", () => {
    expect(
      resolveStoryImportPath("../../foundation/ui/src/components/button/button.stories.tsx"),
    ).toBe("foundation/ui/src/components/button/button.stories.tsx");
    expect(
      resolveStoryImportPath("../../capabilities/reviews/web/src/views/banner.stories.tsx"),
    ).toBe("capabilities/reviews/web/src/views/banner.stories.tsx");
  });

  test("maps preview-stats module names to repository paths", () => {
    expect(resolveStatsModulePath("./../../foundation/ui/src/button/button.tsx")).toBe(
      "foundation/ui/src/button/button.tsx",
    );
    expect(resolveStatsModulePath("./../../foundation/ui/src/a.module.css?used")).toBe(
      "foundation/ui/src/a.module.css",
    );
    expect(resolveStatsModulePath("./.storybook/preview.tsx")).toBe(
      "tooling/storybook/.storybook/preview.tsx",
    );
    expect(resolveStatsModulePath("/virtual:/@storybook/builder-vite/project-annotations.js")).toBe(
      EVERY_STORY,
    );
    expect(resolveStatsModulePath("/virtual:/@storybook/builder-vite/storybook-stories.js")).toBe(
      null,
    );
    expect(resolveStatsModulePath("\0vite/preload-helper.js")).toBe(null);
    expect(resolveStatsModulePath("./../../node_modules/.pnpm/react/index.js")).toBe(null);
    const importers = buildImporterGraph(previewStatsSchema.parse(previewStats));
    expect(importers.get("foundation/ui/src/button/button.tsx")).toEqual(
      new Set([
        "foundation/ui/src/button/button.stories.tsx",
        "foundation/ui/src/dialog/dialog.tsx",
        "capabilities/decisions/web/src/views/decision-editor.tsx",
      ]),
    );
  });
});
