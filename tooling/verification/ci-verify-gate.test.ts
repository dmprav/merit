import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "vite-plus/test";

import { evaluateVerificationGate } from "./ci-verify-gate.ts";

const success = { result: "success" };
const skipped = { result: "skipped" };
const renovateOnly = { result: "success", outputs: { renovate_only: "true" } };

test.each([
  [
    "the main build succeeded",
    { preflight: success, build: success, coverage: success, "docs-verify": skipped },
  ],
  ["docs verification succeeded", { preflight: success, build: skipped, "docs-verify": success }],
  [
    "Renovate alone succeeded on a Renovate-only change",
    { preflight: renovateOnly, build: skipped, renovate: success, "docs-verify": skipped },
  ],
] as const)("the gate passes when %s", (_, needs) => {
  expect(evaluateVerificationGate(needs).failures).toEqual([]);
});

test.each([
  ["preflight is missing", { build: success, coverage: success }, ["preflight did not succeed"]],
  ["preflight was skipped", { preflight: skipped, build: skipped }, ["preflight did not succeed"]],
  [
    "the build passed without coverage",
    { preflight: success, build: success, coverage: skipped },
    ["coverage did not run"],
  ],
  [
    "every verification path was skipped",
    { preflight: success, build: skipped, "docs-verify": skipped, renovate: skipped },
    ["no verification path ran"],
  ],
  [
    "only Renovate succeeded on a mixed change",
    { preflight: { result: "success", outputs: { renovate_only: "false" } }, renovate: success },
    ["no verification path ran"],
  ],
  [
    "a dependency failed and another was cancelled despite a successful build",
    {
      preflight: success,
      build: success,
      coverage: success,
      "browser-devtools": { result: "failure" },
      "browser-demo": { result: "cancelled" },
    },
    ["browser-devtools: failure", "browser-demo: cancelled"],
  ],
] as const)("the gate fails when %s", (_, needs, failures) => {
  expect(evaluateVerificationGate(needs).failures).toEqual(failures);
});

const gateScript = fileURLToPath(new URL("./ci-verify-gate.ts", import.meta.url));

test("the Node command appends the job summary and exits nonzero on failure", () => {
  const dir = mkdtempSync(join(tmpdir(), "merit-verify-gate-"));
  try {
    const summaryPath = join(dir, "summary.md");
    writeFileSync(summaryPath, "An earlier step\n");
    const result = spawnSync(process.execPath, [gateScript], {
      encoding: "utf8",
      env: {
        ...process.env,
        NEEDS_JSON: JSON.stringify({ preflight: success, build: { result: "failure" } }),
        GITHUB_STEP_SUMMARY: summaryPath,
      },
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toBe("Verification failed: build: failure, no verification path ran\n");
    expect(readFileSync(summaryPath, "utf8")).toBe(
      [
        "An earlier step",
        "### Verification Gate",
        "",
        "| Job | Outcome |",
        "| --- | --- |",
        "| preflight | success |",
        "| build | failure |",
        "",
      ].join("\n"),
    );
    expect(result.stdout).toContain("| build | failure |");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Node command rejects invalid job input", () => {
  const result = spawnSync(process.execPath, [gateScript], {
    encoding: "utf8",
    env: { ...process.env, NEEDS_JSON: '{"preflight":{"result":true}}' },
  });

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "NEEDS_JSON must be a GitHub Actions needs object with job results.",
  );
});
