import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test, vi } from "vite-plus/test";

import { REPO_ROOT } from "../paths.ts";
import {
  CROSS_BROWSER_LABEL,
  classifyChangedFiles,
  diffFiles,
  loadWorkspacePackages,
  parseLabels,
} from "./ci-changes.ts";
import { isolateGitEnv, scratchDiff } from "./scratch-repo.ts";

const workspacePackages = loadWorkspacePackages(REPO_ROOT);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ci-changes", () => {
  test("lists both paths of a renamed file so the package it left is checked", () => {
    const content = "export const moved = 1;\n".repeat(20);
    const { dir, range } = scratchDiff(
      { "foundation/b/moved.ts": content },
      { base: { "foundation/a/moved.ts": content }, remove: ["foundation/a/moved.ts"] },
    );
    try {
      isolateGitEnv();
      expect(diffFiles(dir, range).toSorted()).toEqual([
        "foundation/a/moved.ts",
        "foundation/b/moved.ts",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each(["other", "@merit/*", "@merit/a b", "@merit/trailing\n"])(
    "rejects invalid workspace package name %j before producing filters",
    (name) => {
      const root = mkdtempSync(join(tmpdir(), "merit-ci-manifest-"));
      try {
        mkdirSync(join(root, "app"));
        writeFileSync(join(root, "app/package.json"), JSON.stringify({ name }));
        expect(() => loadWorkspacePackages(root)).toThrow(
          "Invalid Merit package name in app/package.json",
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  test("runs full suite on non-PR events", () => {
    for (const eventName of ["push", "workflow_dispatch"]) {
      const result = classifyChangedFiles({
        eventName,
        changedFiles: ["docs/README.md"],
        workspacePackages,
      });
      expect(result.full_run).toBe(true);
      expect(result.docs_only).toBe(false);
      expect(result.run_app).toBe(true);
      expect(result.run_storybook).toBe(true);
      expect(result.run_release_image).toBe(eventName === "workflow_dispatch");
      expect(result.run_tooling).toBe(true);
      expect(result.package_filters).toEqual(["@merit/*", "!@merit/storybook"]);
    }
  });

  test("classifies docs-only PRs including package READMEs", () => {
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["docs/guides/verification.md", "capabilities/grants/business/README.md"],
      workspacePackages,
    });
    expect(result.docs_only).toBe(true);
    expect(result.renovate_only).toBe(false);
    expect(result.full_run).toBe(false);
    expect(result.run_app).toBe(false);
    expect(result.run_storybook).toBe(false);
  });

  test.each([
    ["tooling/evals/cli.ts", ["@merit/app", "@merit/evals"]],
    ["tooling/evals/src/checkpoint.ts", ["@merit/app", "@merit/evals"]],
    ["tooling/evals/src/report.ts", ["@merit/app", "@merit/evals"]],
    ["app/tests/evals/mcp/run.ts", ["@merit/app"]],
  ])("selects app integration and affected package tests for %s", (file, packageFilters) => {
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: [file],
      workspacePackages,
    });
    expect(result.full_run).toBe(false);
    expect(result.run_app).toBe(true);
    expect(result.run_package_tests).toBe(true);
    expect(result.package_filters).toEqual(packageFilters);
  });

  test("routes verification records like documentation", () => {
    const docsResult = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["docs/guides/verification.md", "verifications/42.md"],
      workspacePackages,
    });
    expect(docsResult.docs_only).toBe(true);

    const cleanupResult = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["verifications/40.md", "verifications/41.md"],
      workspacePackages,
    });
    expect(cleanupResult.docs_only).toBe(true);

    const codeResult = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["capabilities/grantmaking/business/src/index.ts", "verifications/42.md"],
      workspacePackages,
    });
    expect(codeResult.docs_only).toBe(false);
    expect(codeResult.full_run).toBe(false);
    expect(codeResult.run_tooling).toBe(false);
    expect(codeResult.package_filters).toContain("@merit/grantmaking");

    const renovateResult = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["renovate.json", "verifications/42.md"],
      workspacePackages,
    });
    expect(renovateResult.renovate_only).toBe(true);
    expect(renovateResult.docs_only).toBe(false);
    expect(renovateResult.full_run).toBe(false);
  });

  test("classifies renovate-only PRs without triggering full suite", () => {
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["renovate.json"],
      workspacePackages,
    });
    expect(result.renovate).toBe(true);
    expect(result.renovate_only).toBe(true);
    expect(result.docs_only).toBe(false);
    expect(result.full_run).toBe(false);
    expect(result.run_app).toBe(false);
  });

  test.each([
    ".github/workflows/verify.yml",
    "tooling/verification/workspace-browser/Dockerfile",
    "tooling/verification/workspace-browser/run-ci-shard.sh",
  ])("triggers full_run for CI infrastructure %s", (file) => {
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: [file],
      workspacePackages,
    });
    expect(result.full_run).toBe(true);
    expect(result.renovate).toBe(false);
    expect(result.run_app).toBe(true);
    expect(result.run_storybook).toBe(true);
    expect(result.run_release_image).toBe(file === ".github/workflows/verify.yml");
    expect(result.run_tooling).toBe(true);
  });

  test("builds and tests stories for transitive changes to packages they import", () => {
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["capabilities/grantmaking/business/src/index.ts"],
      workspacePackages,
    });
    expect(result.full_run).toBe(false);
    expect(result.run_app).toBe(true);
    expect(result.run_storybook).toBe(true);
    expect(result.run_tooling).toBe(false);
    expect(result.run_package_tests).toBe(true);
    expect(result.package_filters).toContain("@merit/grantmaking");
    expect(result.package_filters).toContain("@merit/app");
  });

  test("skips Storybook for an app server change", () => {
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["app/src/server/application-pdfs/validate.server.ts"],
      workspacePackages,
    });
    expect(result.run_app).toBe(true);
    expect(result.run_storybook).toBe(false);
    expect(result.run_release_image).toBe(false);
  });

  test("routes shared UI changes to both app and storybook", () => {
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["foundation/ui/src/index.ts"],
      workspacePackages,
    });
    expect(result.full_run).toBe(false);
    expect(result.run_app).toBe(true);
    expect(result.run_storybook).toBe(true);
  });

  test("routes reviewer tool changes to the AI package and MCP consumer", () => {
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["capabilities/reviews/ai/src/tools.ts"],
      workspacePackages,
    });
    expect(result.package_filters).toContain("@merit/reviews-ai");
    expect(result.package_filters).toContain("@merit/mcp");
    expect(result.run_app).toBe(true);
  });

  test("routes direct Storybook story sources in forms and capability web packages", () => {
    const formsResult = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["foundation/forms/src/form/form-dialog.stories.tsx"],
      workspacePackages,
    });
    expect(formsResult.run_storybook).toBe(true);
    expect(formsResult.run_app).toBe(true);

    const webResult = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["capabilities/reviews/web/src/components/assessment.stories.tsx"],
      workspacePackages,
    });
    expect(webResult.run_storybook).toBe(true);
    expect(webResult.run_app).toBe(true);
  });

  test.each([
    "Dockerfile",
    ".dockerignore",
    "app/runtime/start",
    "tooling/deploy/release.py",
    "pnpm-lock.yaml",
  ])("checks the production image when %s changes", (file) => {
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: [file],
      workspacePackages,
    });
    expect(result.run_release_image).toBe(true);
  });

  test("skips the production image check for a docs-only pull request", () => {
    const result = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["docs/guides/deployment.md"],
      workspacePackages,
    });
    expect(result.run_release_image).toBe(false);
  });
  test.each([
    ["pull_request", ["capabilities/grantmaking/business/src/index.ts"], false],
    ["pull_request", ["docs/guides/verification.md"], false],
    ["pull_request", ["pnpm-lock.yaml"], true],
    ["pull_request", ["foundation/ui/package.json", "foundation/ui/src/index.ts"], true],
    ["pull_request", ["pnpm-workspace.yaml"], true],
    ["push", ["docs/README.md"], false],
    ["push", ["package.json"], true],
    ["push", null, true],
    ["workflow_dispatch", ["docs/README.md"], true],
  ] as const)(
    "marks dependency changes for %s of %j as %s",
    (eventName, changedFiles, expected) => {
      const result = classifyChangedFiles({
        eventName,
        changedFiles: changedFiles === null ? null : [...changedFiles],
        workspacePackages,
      });
      expect(result.dependencies_changed).toBe(expected);
    },
  );

  test.each([
    { file: "./ci-changes.ts", local: ["./verification-record.ts", "./workspace-graph.ts"] },
    { file: "./verification-record.ts", local: [] },
    { file: "./workspace-graph.ts", local: [] },
  ])("$file loads without installed dependencies", ({ file, local }) => {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const specifiers = [
      ...source.matchAll(/^(?:import|export) (?:[^;]*? from )?"([^"]+)";$/gms),
    ].map(([, specifier]) => specifier);
    expect(specifiers.length).toBeGreaterThan(0);
    const localImports = new Set(specifiers.filter((specifier) => !specifier?.startsWith("node:")));
    expect(localImports).toEqual(new Set(local));
  });

  test("routes package configs, agent, hook, and review-config changes to the tooling job", () => {
    for (const files of [
      [".agents/hooks/guard-git.mjs"],
      [".vite-hooks/pre-commit"],
      [".agents/skills/build-feature/review.md"],
      [".claude/settings.json"],
      [".claude/agents/feature-reviewer.md"],
      [".greptile/files.json"],
      [".coderabbit.yaml"],
      ["foundation/http/vite.config.ts"],
      ["capabilities/decisions/web/vite.config.ts"],
    ]) {
      const result = classifyChangedFiles({
        eventName: "pull_request",
        changedFiles: files,
        workspacePackages,
      });
      expect(result.docs_only).toBe(false);
      expect(result.run_tooling).toBe(true);
    }
  });

  test("runs Chromium-only shards on ordinary PRs and full cross-browser shards on main or manual runs", () => {
    const prResult = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["foundation/ui/src/index.ts"],
      workspacePackages,
    });
    expect(prResult.run_cross_browser).toBe(false);
    expect(prResult.storybook_shards).toEqual(["1/4", "2/4", "3/4", "4/4"]);
    expect(prResult.demo_shards).toEqual(["1/2", "2/2"]);
    expect(prResult.workspace_shards).toEqual(["1/4", "2/4", "3/4", "4/4"]);

    for (const eventName of ["push", "workflow_dispatch"]) {
      const fullResult = classifyChangedFiles({
        eventName,
        changedFiles: ["foundation/ui/src/index.ts"],
        workspacePackages,
      });
      expect(fullResult.run_cross_browser).toBe(true);
      expect(fullResult.storybook_shards).toEqual(["1/5", "2/5", "3/5", "4/5", "5/5"]);
      expect(fullResult.demo_shards).toEqual(["1/3", "2/3", "3/3"]);
      expect(fullResult.workspace_shards).toEqual(["1/6", "2/6", "3/6", "4/6", "5/6", "6/6"]);
    }
  });

  test("enables cross-browser PR runs for the opt-in label, unknown diffs, and browser infrastructure changes", () => {
    const labelled = classifyChangedFiles({
      eventName: "pull_request",
      changedFiles: ["foundation/ui/src/index.ts"],
      workspacePackages,
      labels: ["agent:read", CROSS_BROWSER_LABEL],
    });
    expect(labelled.run_cross_browser).toBe(true);
    expect(labelled.storybook_shards).toHaveLength(5);
    expect(labelled.demo_shards).toHaveLength(3);
    expect(labelled.workspace_shards).toHaveLength(6);

    for (const changedFiles of [
      null,
      [],
      ["tooling/testing/browser/config.ts"],
      ["tooling/testing/playwright.config.ts"],
      ["tooling/storybook/playwright.config.ts"],
      ["app/tests/browser/playwright.config.ts"],
      ["app/tests/browser/workspace.playwright.config.ts"],
      ["tooling/verification/workspace-browser/Dockerfile"],
      ["tooling/verification/workspace-browser/run-ci-shard.sh"],
      [".github/workflows/verify.yml"],
    ]) {
      const result = classifyChangedFiles({
        eventName: "pull_request",
        changedFiles,
        workspacePackages,
      });
      expect(
        result.run_cross_browser,
        `expected cross-browser for ${JSON.stringify(changedFiles)}`,
      ).toBe(true);
    }
  });

  test("parses PR label JSON safely", () => {
    expect(parseLabels(undefined)).toEqual([]);
    expect(parseLabels("")).toEqual([]);
    expect(parseLabels("not-json")).toEqual([]);
    expect(parseLabels('{"not":"array"}')).toEqual([]);
    expect(parseLabels('["agent:read", 42, "ci:cross-browser"]')).toEqual([
      "agent:read",
      "ci:cross-browser",
    ]);
  });
});
