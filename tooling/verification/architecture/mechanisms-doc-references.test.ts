import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { validateMechanismMap } from "./mechanisms";
import type { Mechanism } from "./mechanisms.config";

const withTempRepo = (files: Record<string, string>, run: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "merit-mechanism-refs-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = join(dir, relPath);
      mkdirSync(join(fullPath, ".."), { recursive: true });
      writeFileSync(fullPath, content);
    }
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const mechanism = (overrides: Partial<Mechanism>): Mechanism => ({
  id: "sample-mechanism",
  summary: "Short single-line summary of the shared mechanism.",
  contracts: ["foundation/sample/src/**"],
  adapters: [],
  docs: ["docs/guide.md"],
  decisions: [],
  ...overrides,
});

const guide = [
  "# Guide",
  "",
  "## Share builders and verify against `pg_catalog`",
  "",
  "## Inputs & outputs",
  "",
  "## Setup",
  "",
  "## Setup",
  "",
].join("\n");

it("accepts the anchors GitHub and remark generate for headings", () => {
  withTempRepo(
    { "foundation/sample/src/index.ts": "export {};\n", "docs/guide.md": guide },
    (dir) => {
      expect(
        validateMechanismMap(
          [
            mechanism({
              docs: [
                "docs/guide.md#share-builders-and-verify-against-pg_catalog",
                "docs/guide.md#inputs--outputs",
                "docs/guide.md#setup-1",
              ],
            }),
          ],
          dir,
        ),
      ).toEqual([]);
    },
  );
});

it("rejects anchors GitHub does not generate for headings", () => {
  withTempRepo(
    { "foundation/sample/src/index.ts": "export {};\n", "docs/guide.md": guide },
    (dir) => {
      expect(
        validateMechanismMap(
          [
            mechanism({
              docs: [
                "docs/guide.md#share-builders-and-verify-against-pgcatalog",
                "docs/guide.md#inputs-outputs",
              ],
            }),
          ],
          dir,
        ),
      ).toHaveLength(2);
    },
  );
});

it("rejects a decision superseded on its status line", () => {
  withTempRepo(
    {
      "foundation/sample/src/index.ts": "export {};\n",
      "docs/guide.md": guide,
      "docs/decisions/0001-sample.md":
        "# Use X\n\nAccepted 7 November 2026. Superseded by [0002](0002-y.md) on 1 December 2026.\n",
    },
    (dir) => {
      expect(
        validateMechanismMap([mechanism({ decisions: ["docs/decisions/0001-sample.md"] })], dir),
      ).toEqual([expect.stringContaining("superseded")]);
    },
  );
});
