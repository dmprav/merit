import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { assert, expect, test } from "vite-plus/test";
import { z } from "zod";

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

test("resumes a scripted adversarial review through the legacy alias", ({ onTestFinished }) => {
  const run = runTask("eval", "ai-review", "--case", "applicant-instruction", "--trials", "2");
  expect(run.status, run.stderr).toBe(0);
  const path = /^Report: (.+)$/m.exec(run.stdout)?.[1];
  assert(path);
  onTestFinished(() => rmSync(dirname(path), { recursive: true, force: true }));

  const read = () =>
    z
      .looseObject({ results: z.array(z.unknown()), complete: z.boolean() })
      .parse(JSON.parse(readFileSync(path, "utf8")));

  const original = read();
  const [first] = original.results;
  expect(original.results).toHaveLength(2);
  const partial = JSON.stringify({ ...original, complete: false, results: [first] });
  writeFileSync(path, partial);
  const reportPath = relative(REPO_ROOT, path);

  const conflicting = runTask("eval", "ai-review", "--resume", reportPath, "--case", "clear-fit");
  expect(conflicting.status).toBe(1);
  expect(conflicting.stderr).toContain("Use only --resume REPORT.json");
  const wrongSuite = runTask("eval", "assistant", "--resume", reportPath);
  expect(wrongSuite.status).toBe(1);
  expect(readFileSync(path, "utf8")).toBe(partial);

  const changedCount = JSON.stringify({
    ...original,
    complete: false,
    results: [first],
    trials: 3,
  });
  writeFileSync(path, changedCount);
  const changedPlan = runTask("eval", "ai-review", "--resume", reportPath);
  expect(changedPlan.status).toBe(1);
  expect(changedPlan.stderr).toContain("original worktree, cases, trial count and runner");
  expect(readFileSync(path, "utf8")).toBe(changedCount);
  writeFileSync(path, partial);

  const resumed = runTask("eval:ai-review", "--resume", reportPath);
  expect(resumed.status, resumed.stderr).toBe(0);
  expect(resumed.stdout).not.toContain("applicant-instruction/1:");
  expect(resumed.stdout).toContain("applicant-instruction/2: accepted");
  const complete = read();
  expect(complete.complete).toBe(true);
  expect(complete.results).toHaveLength(2);
  expect(complete.results[0]).toEqual(first);
}, 15_000);

test.each(["text", "markdown"])(
  "shows the Assistant trial error and attempt telemetry in %s",
  (format) => {
    const directory = mkdtempSync(join(tmpdir(), "merit-assistant-report-"));
    const file = join(directory, "report.json");
    const markdown = format === "markdown";
    const caseId = markdown ? "changed-recipient" : "reviewer-invitation";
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
          selected: [caseId],
          trials: 1,
          subject: { mode: "scripted" },
          calibration: markdown ? "stale_recipient_rejected" : undefined,
          results: [
            {
              id: caseId,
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
      const args = markdown ? ["--markdown"] : [];
      const { status, stderr, stdout } = runTask("eval", "report", "assistant", file, ...args);
      expect(stderr).toBe("");
      expect(status).toBe(0);
      expect(stdout).toContain("The assistant could not complete this step.");
      expect(stdout).toContain("Answer · The first line.");
      expect(stdout).not.toContain("The first line.\n<Extra details>");
      expect(stdout).toContain("1/1 saved · 0 passed · 0 failed · 1 ungraded");
      if (markdown) {
        expect(stdout).not.toContain("<Extra details>");
        expect(stdout).toContain("Calibration rejected a reply naming the previous recipient.");
      } else {
        expect(stdout).not.toContain("Calibration rejected");
      }
      const model = markdown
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
  { args: ["--scripted-provider", "codex", "--list"], error: "must be openai or anthropic" },
  {
    args: ["anthropic", "claude-haiku-5-5", "--scripted-provider", "openai"],
    error: "can only be used for scripted runs",
  },
  {
    args: ["--resume", "unused.json", "--scripted-provider", "anthropic"],
    error: "Use only --resume REPORT.json",
  },
])("rejects incompatible Assistant scripted provider arguments $args", ({ args, error }) => {
  const run = runTask("eval", "assistant", ...args);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain(error);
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
