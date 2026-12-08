import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vite-plus/test";
import { z } from "zod";

import { runProcess } from "../../testing/process";
import architectureConfig from "./config";

const vpPackage = fileURLToPath(import.meta.resolve("vite-plus/package.json"));
const oxlint = join(dirname(createRequire(vpPackage).resolve("oxlint/package.json")), "bin/oxlint");
const reportSchema = z.object({
  diagnostics: z.array(z.object({ message: z.string(), filename: z.string() })),
});
const crossCapabilityMessage =
  "Capability server imports require an approved consumer and public entry";

const packages = {
  "capabilities/recommendations/business/package.json": {
    name: "@merit/recommendations",
    type: "module",
    exports: { "./domain": "./src/domain/index.ts" },
  },
  "capabilities/recommendations/web/package.json": {
    name: "@merit/recommendations-web",
    type: "module",
    exports: { "./judgment": "./src/judgment.ts" },
  },
  "capabilities/decisions/business/package.json": {
    name: "@merit/decisions",
    type: "module",
    exports: { "./domain": "./src/domain/index.ts" },
  },
  "capabilities/decisions/web/package.json": {
    name: "@merit/decisions-web",
    type: "module",
    exports: { ".": "./src/index.ts" },
  },
};

const lintFixture = async (files: Record<string, string>) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "merit-direction-"));
  try {
    const contents: Record<string, string> = {
      ".gitignore": "node_modules/\n",
      "package.json": JSON.stringify({ private: true, type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { moduleResolution: "bundler", module: "esnext", target: "es2023" },
      }),
      ...Object.fromEntries(
        Object.entries(packages).map(([path, manifest]) => [path, JSON.stringify(manifest)]),
      ),
      "capabilities/recommendations/business/src/domain/index.ts":
        "export type Recommendation = number;",
      "capabilities/recommendations/web/src/judgment.ts": "export const judgment = 1;",
      ...files,
    };
    for (const [path, text] of Object.entries(contents)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    mkdirSync(join(root, "node_modules/@merit"), { recursive: true });
    for (const [path, manifest] of Object.entries(packages)) {
      symlinkSync(join(root, dirname(path)), join(root, "node_modules", manifest.name), "dir");
    }
    const baseLint = architectureConfig.lint;
    if (!baseLint) {
      throw new Error("Expected architectureConfig.lint to be defined.");
    }
    const oxlintConfig = join(root, ".oxlintrc.merit.json");
    writeFileSync(
      oxlintConfig,
      JSON.stringify({
        ...baseLint,
        ignorePatterns: [...(baseLint.ignorePatterns ?? []), ".oxlintrc.merit.json"],
        settings: { ...baseLint.settings, "boundaries/root-path": root },
      }),
    );
    const result = await runProcess(
      process.execPath,
      [oxlint, "--config", oxlintConfig, "--format", "json", "."],
      { cwd: root, timeoutMs: 15_000 },
    );
    return reportSchema
      .parse(JSON.parse(result.stdout))
      .diagnostics.filter(({ message }) => message.includes(crossCapabilityMessage))
      .map(({ filename }) => filename);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

describe("capability dependency direction", { timeout: 30_000 }, () => {
  test("peer capabilities stay independent in web packages as in business packages", async () => {
    const reported = await lintFixture({
      "capabilities/decisions/business/src/domain/index.ts":
        'export type { Recommendation } from "@merit/recommendations/domain";',
      "capabilities/decisions/web/src/index.ts":
        'export type { Recommendation } from "@merit/recommendations/domain";',
      "capabilities/decisions/web/src/judgment.ts":
        'export { judgment } from "@merit/recommendations-web/judgment";',
    });

    expect(reported.toSorted()).toEqual([
      "capabilities/decisions/business/src/domain/index.ts",
      "capabilities/decisions/web/src/index.ts",
      "capabilities/decisions/web/src/judgment.ts",
    ]);
  });
});
