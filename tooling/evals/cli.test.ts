import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

test.each(["text", "markdown"])(
  "shows the Assistant trial error and attempt telemetry in %s",
  (format) => {
    const directory = mkdtempSync(join(tmpdir(), "merit-assistant-report-"));
    const file = join(directory, "report.json");
    try {
      writeFileSync(
        file,
        JSON.stringify({
          version: 1,
          startedAt: "2026-12-03T00:00:00.000Z",
          head: "revision",
          casesHash: "a".repeat(64),
          subjectHash: "b".repeat(64),
          complete: true,
          selected: ["reviewer-invitation"],
          trials: 1,
          subject: { mode: "scripted" },
          results: [
            {
              id: "reviewer-invitation",
              trial: 1,
              status: "provider_error",
              grade: null,
              checks: [{ name: "Delivery took place", passed: false }],
              error: "The assistant could not complete this step.",
              answer: "The first line.\n<Extra details>",
              attempts: [
                {
                  outcome: "succeeded",
                  elapsedMs: 21,
                  httpStatus: 200,
                  inputTokens: 0,
                  outputTokens: 6,
                  returnedModel: "gpt-4.1-mini\n<Untrusted model>\t",
                },
                {
                  outcome: "http_error",
                  elapsedMs: 9,
                  httpStatus: 503,
                  inputTokens: null,
                  outputTokens: null,
                  returnedModel: null,
                },
              ],
            },
          ],
        }),
      );
      const args = format === "markdown" ? ["--markdown"] : [];
      const { status, stderr, stdout } = runTask("eval", "report", "assistant", file, ...args);
      expect(stderr).toBe("");
      expect(status).toBe(0);
      expect(stdout).toContain("The assistant could not complete this step.");
      expect(stdout).toContain("Answer · The first line.");
      expect(stdout).not.toContain("The first line.\n<Extra details>");
      if (format === "markdown") {
        expect(stdout).not.toContain("<Extra details>");
      }
      const model =
        format === "markdown"
          ? String.raw`gpt-4.1-mini\\n\<Untrusted model\>\\t`
          : String.raw`gpt-4.1-mini\n<Untrusted model>\t`;
      expect(stdout).toContain(
        `succeeded · 21 ms · HTTP 200 · 0 input tokens · 6 output tokens · ${model}\n`,
      );
      expect(stdout).toContain("http_error · 9 ms · HTTP 503");
      expect(stdout).toContain("Fail · Delivery took place");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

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
