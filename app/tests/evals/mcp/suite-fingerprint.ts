import { fileURLToPath } from "node:url";

import { evalFiles, fingerprint, sourceDigests, worktreeIdentity } from "@merit/evals/fingerprint";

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

const trackedSources = (paths: string[]) =>
  sourceDigests(
    root,
    evalFiles(root, ["--cached", "--others", "--exclude-standard", "--", ...paths]).filter(
      (path) => !/\.(?:test|integration)\.ts$/.test(path),
    ),
  );

export const fingerprintSuite = (
  selected: EvalCase[],
  readOnlyTools: readonly string[],
  subject: EvalSubject,
) => {
  const identity = worktreeIdentity(root);
  const casesHash = fingerprint({
    // Bump when changing shared fixture behavior outside the case source list.
    graderVersion: 17,
    selected,
    readOnlyToolNames: [...readOnlyTools].sort(),
    sources: trackedSources(caseSources),
  });
  const subjectHash = fingerprint({ ...subject, sources: trackedSources(subjectSources) });
  return { ...identity, casesHash, subjectHash };
};
