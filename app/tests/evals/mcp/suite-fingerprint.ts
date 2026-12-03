import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { fingerprint } from "@merit/evals/fingerprint";

import type { EvalCase } from "./definition.ts";
import type { EvalSubject } from "./mcp-report.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

const caseSources = [
  "app/src/server/demo/demo-workspace.server.ts",
  "app/tests/evals/mcp/catalog-trial.ts",
  "app/tests/evals/mcp/definition.ts",
  "app/tests/evals/mcp/grade.ts",
  "app/tests/evals/mcp/result.ts",
  "app/tests/evals/mcp/scenario.ts",
  "app/tests/evals/mcp/server.ts",
  "app/tests/evals/mcp/tool-selection.ts",
  "app/tests/evals/mcp/workflows",
  "app/tests/fixtures/ai-reviewer-stub.ts",
  "app/tests/fixtures/transport-test.ts",
  "capabilities/applications/business/tests/application-test.ts",
  "capabilities/grantmaking/business/src/examples",
  "capabilities/grantmaking/business/src/server/demo.ts",
  "capabilities/grantmaking/business/src/server/persistence/commands/demo.ts",
  "capabilities/grantmaking/business/tests/application-work.ts",
  "capabilities/grantmaking/business/tests/round-test.ts",
  "capabilities/organizations/business/src/server/testing.ts",
  "capabilities/organizations/business/tests/seed-workspace.ts",
  "capabilities/organizations/business/tests/workspace-test.ts",
  "capabilities/reviews/business/src/server/testing.ts",
  "capabilities/rounds/business/tests/round-test.ts",
  "foundation/money/src/index.ts",
  "interfaces/product/src/links.ts",
  "tooling/testing/database/database-test.ts",
];

const subjectSources = [
  "app/src/server/mcp.server.ts",
  "app/src/server/services.server.ts",
  "app/tests/evals/mcp/runners",
  "app/tests/evals/mcp/server.ts",
  "interfaces/mcp/src",
  "foundation/ai/src",
  ":(glob)capabilities/*/ai/src/**",
  "pnpm-lock.yaml",
];

const git = (args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });

const files = (args: string[]) =>
  [
    ...new Set(
      git(["ls-files", "-z", ...args])
        .split("\0")
        .filter(Boolean),
    ),
  ].sort();

const sourceDigests = (paths: string[]) =>
  paths.map((path) => {
    try {
      return [
        path,
        createHash("sha256")
          .update(readFileSync(join(root, path)))
          .digest("hex"),
      ];
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return [path, null];
      }
      throw error;
    }
  });

const trackedSources = (paths: string[]) =>
  sourceDigests(
    files(["--cached", "--others", "--exclude-standard", "--", ...paths]).filter(
      (path) => !/\.(?:test|integration)\.ts$/.test(path),
    ),
  );

export const fingerprintSuite = (
  selected: EvalCase[],
  readOnlyTools: readonly string[],
  subject: EvalSubject,
) => {
  const head = git(["rev-parse", "HEAD"]).trim();
  const casesHash = fingerprint({
    // Bump when changing shared fixture behavior outside the case source list.
    graderVersion: 17,
    selected,
    readOnlyToolNames: [...readOnlyTools].sort(),
    sources: trackedSources(caseSources),
  });
  const subjectHash = fingerprint({ ...subject, sources: trackedSources(subjectSources) });
  return {
    head,
    casesHash,
    subjectHash,
    sourceHash: fingerprint({
      head,
      edits: git(["diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD", "--"]),
      untracked: sourceDigests(
        files([
          "--others",
          "--exclude-standard",
          "--",
          ":(glob)app/**/*.ts",
          ":(glob)capabilities/**/*.ts",
          ":(glob)foundation/**/*.ts",
          ":(glob)interfaces/**/*.ts",
          ":(glob)tooling/**/*.ts",
        ]),
      ),
    }),
  };
};
