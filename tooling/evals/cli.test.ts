import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { expect, test } from "vite-plus/test";

import { REPO_ROOT } from "../paths.ts";

const runTask = (...args: string[]) =>
  spawnSync(join(REPO_ROOT, "node_modules/.bin/vp"), ["run", ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });

test.each([["--help"], ["report", "-h"]])("prints eval help for %s", (...args) => {
  const { status, stdout } = runTask("eval", ...args);
  expect(status).toBe(0);
  expect(stdout).toContain("vp run eval <mcp|ai-review|assistant> [suite args]");
  expect(stdout).toContain("vp run eval report <mcp|ai-review|assistant> [report args]");
});

test("rejects an unknown route before forwarding its arguments", () => {
  const { status, stderr } = runTask("eval", "report", "unknown", "--invalid-child-flag");
  expect(status).toBe(2);
  expect(stderr).toContain("Unknown eval suite: unknown");
  expect(stderr).toContain("Usage: vp run eval");
  expect(stderr).not.toContain("invalid-child-flag");
});

test("forwards a root-relative report path literally and preserves the report exit code", () => {
  const path = "missing report $UNEXPANDED; echo literal.json";
  const { status, stderr } = runTask("eval", "report", "assistant", path, "--markdown");
  expect(status).toBe(1);
  expect(stderr).toContain(`ENOENT: no such file or directory, open '${join(REPO_ROOT, path)}'`);
});

test.each([
  ["mcp", "compose-invite"],
  ["ai-review", "clear-fit"],
  ["assistant", "changed-recipient"],
])("keeps the legacy %s run and report aliases", (suite, caseId) => {
  const run = runTask(`eval:${suite}`, "--list", "--case", caseId);
  expect(run.status).toBe(0);
  expect(run.stdout).toMatch(new RegExp(`^${caseId}(?:\\s|$)`, "m"));

  const report = runTask(`eval:${suite}:report`);
  expect(report.status).toBe(1);
  expect(report.stderr).toContain(`Usage: vp run eval report ${suite} [--markdown]`);
});
