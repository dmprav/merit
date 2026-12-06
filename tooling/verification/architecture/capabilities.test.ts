import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, test } from "vite-plus/test";
import { z } from "zod";

import { checkCapabilityDependencies, checkPublicExampleImports } from "./capabilities.ts";

const packageName = z.object({ name: z.string() });

const check = (files: Record<string, string>, checkDependencies = checkCapabilityDependencies) => {
  const root = mkdtempSync(join(tmpdir(), "merit-capabilities-"));
  try {
    const modules = join(root, "node_modules");
    mkdirSync(join(modules, "@merit"), { recursive: true });
    for (const [path, contents] of Object.entries({
      "capabilities/rounds/business/package.json": '{"name":"@merit/rounds"}',
      "capabilities/access/package.json": '{"name":"@merit/access"}',
      "capabilities/reviews/business/package.json": '{"name":"@merit/reviews"}',
      "capabilities/reviews/web/package.json": '{"name":"@merit/reviews-web"}',
      "capabilities/grantmaking/business/package.json": '{"name":"@merit/grantmaking"}',
      "capabilities/grantmaking/ai/package.json": '{"name":"@merit/grantmaking-ai"}',
      ...files,
    })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), contents);
      if (path.endsWith("/package.json")) {
        const { name } = packageName.parse(JSON.parse(contents));
        symlinkSync(dirname(join(root, path)), join(modules, name), "dir");
      }
    }
    return checkDependencies(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test("finds a capability cycle across packages with a type-only return edge", () => {
  const web = "capabilities/reviews/web/src/view.tsx";
  const access = "capabilities/access/src/database/grants.ts";
  const round = "capabilities/rounds/business/src/round.ts";
  expect(
    check({
      [web]: 'export type { Grant } from "@merit/access/grants";',
      [access]: 'export type { Round as Grant } from "@merit/rounds/api";',
      [round]: 'import type { Review } from "@merit/reviews/domain"; export type Round = Review;',
      "capabilities/reviews/business/src/domain.ts": "export type Review = string;",
    }),
  ).toEqual([
    `Capability cycle: access -> rounds -> reviews -> access\n  ${access}\n  ${round}\n  ${web}`,
  ]);
});

test("rejects a one-way import of grantmaking even without a cycle", () => {
  const file = "capabilities/reviews/web/src/view.tsx";
  expect(check({ [file]: 'export type View = import("@merit/grantmaking/api").View;' })).toEqual([
    expect.stringContaining(file),
  ]);
});

test("permits composition within grantmaking, app assembly, interfaces and test fixtures", () => {
  const composition = 'import type { View } from "@merit/grantmaking/api";';
  expect(
    check({
      "capabilities/grantmaking/ai/src/tool.ts": composition,
      "interfaces/product/src/load.ts": composition,
      "app/src/services.ts": composition,
      "capabilities/grantmaking/business/src/index.ts": 'export * from "@merit/reviews/api";',
      "capabilities/reviews/web/node_modules/external/index.js": "not valid $#@!",
      "capabilities/reviews/web/dist/assets/main.js": composition,
      "capabilities/reviews/web/src/testing/examples.ts": composition,
      "capabilities/reviews/web/src/testing.ts": composition,
      "capabilities/reviews/web/src/probe.fixtures.ts": composition,
      "capabilities/reviews/web/src/probe.story-fixtures.tsx": composition,
      "capabilities/reviews/web/src/probe.stories.tsx": composition,
      "capabilities/reviews/web/src/probe.test.tsx": composition,
    }),
  ).toEqual([]);
});

const guide = "interfaces/site/src/features/docs/recommendation-guide.tsx";
const example = "capabilities/grantmaking/web/src/examples/recommendation-example.tsx";
const editor = "capabilities/reviews/web/src/views/editor.tsx";

test("reports the first runtime drafts import through a workspace subpath and relative module", () => {
  expect(
    check(
      {
        [guide]: 'export { editor } from "@merit/reviews-web/editor";',
        "capabilities/reviews/web/package.json": JSON.stringify({
          name: "@merit/reviews-web",
          exports: {
            "./editor": { types: "./src/editor.d.ts", import: "./src/editor.ts" },
          },
        }),
        "capabilities/reviews/web/src/editor.d.ts": "export declare const editor: number;",
        "capabilities/reviews/web/src/editor.ts": 'export { editor } from "./views/editor.js";',
        [editor]: 'import "@merit/drafts"; import "dexie"; export const editor = 1;',
      },
      checkPublicExampleImports,
    ),
  ).toEqual([
    expect.stringContaining(
      [guide, "capabilities/reviews/web/src/editor.ts", editor, "@merit/drafts"].join(" -> "),
    ),
  ]);
});

test("reports a runtime Dexie import reached from a capability example despite a cycle", () => {
  const helper = "capabilities/grantmaking/web/src/helper.ts";
  expect(
    check(
      {
        [example]: 'import "../helper";',
        [helper]:
          'import "./examples/recommendation-example"; export const load = () => import("dexie");',
      },
      checkPublicExampleImports,
    ),
  ).toEqual([expect.stringContaining([example, helper, "dexie"].join(" -> "))]);
});

test.each([
  "?worker",
  "?sharedworker&url",
  "?variant=example#part",
  "#part",
  "?raw#part",
  "?url#part",
])("reports Dexie reached through a runtime module with the %s suffix", (suffix) => {
  const helper = "capabilities/grantmaking/web/src/helper.ts";
  expect(
    check(
      {
        [example]: `import helper from "../helper.ts${suffix}"; export default helper;`,
        [helper]: 'import "dexie"; export default 1;',
      },
      checkPublicExampleImports,
    ),
  ).toEqual([expect.stringContaining([example, helper, "dexie"].join(" -> "))]);
});

test("reports a forbidden package root imported with a query", () => {
  expect(check({ [guide]: 'import "dexie?variant=example";' }, checkPublicExampleImports)).toEqual([
    expect.stringContaining([guide, "dexie?variant=example"].join(" -> ")),
  ]);
});

test.each(["?raw", "?variant=example&url", "?url&worker#part", "#part?raw"])(
  "treats a %s import as an asset",
  (suffix) => {
    expect(
      check(
        {
          [example]: `import asset from "../helper.ts${suffix}"; export default asset;`,
          "capabilities/grantmaking/web/src/helper.ts": 'import "dexie";',
        },
        checkPublicExampleImports,
      ),
    ).toEqual([]);
  },
);

test("allows the in-memory editor, type-only edges, and unreachable product drafts", () => {
  expect(
    check(
      {
        [guide]: [
          'import { editor, type Editor } from "@merit/drafts/editor";',
          'import type { Draft } from "@merit/drafts";',
          'import { type Dexie } from "dexie";',
          'export { type Draft } from "@merit/drafts";',
          'export type * from "../editor-storage";',
          'export type Storage = import("../editor-storage").Storage;',
          "export const example: Editor = editor;",
        ].join("\n"),
        "foundation/drafts/package.json": JSON.stringify({
          name: "@merit/drafts",
          exports: { ".": "./src/index.ts", "./editor": "./src/editor.ts" },
        }),
        "foundation/drafts/src/index.ts": 'import "dexie"; export type Draft = string;',
        "foundation/drafts/src/editor.ts": "export const editor = 1; export type Editor = number;",
        "interfaces/site/src/features/editor-storage.ts":
          'import "dexie"; export type Storage = number;',
        [editor]: 'import "@merit/drafts";',
        "capabilities/grantmaking/web/src/examples/recommendation-example.test.tsx":
          'import "dexie";',
      },
      checkPublicExampleImports,
    ),
  ).toEqual([]);
});
