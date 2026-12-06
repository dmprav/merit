import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, vi } from "vite-plus/test";

import { isolateGitEnv, scratchDiff } from "../scratch-repo.ts";
import { collectRisk, compareRisk, resolvedRisk } from "./crap.ts";
import { mergeCoverage } from "./merge.ts";

test("merges shard and browser hits by repository path and rejects omitted source", () => {
  const root = mkdtempSync(join(tmpdir(), "merit-coverage-"));
  const file = "app/src/server.workflow.ts";
  const point = { line: 1, column: 0 };
  const range = { start: point, end: { ...point, column: 6 } };
  const bodyStatement = { start: { line: 2, column: 2 }, end: { line: 2, column: 8 } };
  const artifacts = join(root, "artifacts");
  const callback = {
    name: "(anonymous_0)",
    decl: range,
    loc: { start: range.end, end: { line: 3, column: 4 } },
    line: 1,
  };
  const branch = { type: "if", loc: range, locations: [range], line: 1 };
  const bodyBranch = { type: "if", loc: bodyStatement, locations: [bodyStatement], line: 2 };

  const artifact = (
    name: string,
    report: string,
    hits: number,
    checkout: string,
    { functionHits, duplicateHits = 0 }: { functionHits?: number; duplicateHits?: number } = {},
  ) => {
    const directory = join(artifacts, name);
    const path = `${checkout}/${file}`;
    const packageReport = name === "coverage-packages";
    const builtReport = name === "coverage-built-app";
    const mappedBody = builtReport && functionHits !== undefined;
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "root.txt"), checkout);
    writeFileSync(
      join(directory, report),
      JSON.stringify({
        [path]: {
          path,
          statementMap: {
            0: range,
            1:
              builtReport && !mappedBody
                ? { start: point, end: { line: 4, column: 0 } }
                : bodyStatement,
            ...(packageReport
              ? { 2: { start: { line: 3, column: 1 }, end: { line: 3, column: 4 } } }
              : {}),
          },
          fnMap: {
            0: packageReport
              ? { ...callback, name: "_temp3", decl: { ...range, start: { ...point, column: 2 } } }
              : callback,
            ...(builtReport
              ? { 1: { ...callback, loc: { ...callback.loc, end: { line: 3, column: null } } } }
              : {}),
          },
          branchMap: { 0: branch, ...(builtReport ? { 1: branch } : {}), 2: bodyBranch },
          s: {
            0: hits,
            1: builtReport ? hits : 0,
            ...(packageReport ? { 2: 2 } : {}),
          },
          f: {
            0: functionHits ?? (packageReport ? 2 : builtReport ? 3 : 0),
            ...(builtReport ? { 1: duplicateHits } : {}),
          },
          b: {
            0: [builtReport ? 3 : 0],
            ...(builtReport ? { 1: [0] } : {}),
            2: [mappedBody ? 7 : 0],
          },
        },
      }),
    );
  };

  try {
    execFileSync("git", ["init", "--quiet", root]);
    mkdirSync(join(root, "app/src"), { recursive: true });
    writeFileSync(join(root, "app/package.json"), '{"name":"@merit/app"}');
    writeFileSync(join(root, file), "run();");
    execFileSync("git", ["-C", root, "add", "app"]);
    artifact("coverage-packages", "app.json", 2, "/package/merit");
    artifact("coverage-storybook", "coverage.json", 3, "/container/merit");
    artifact("coverage-integration-0", "coverage.json", 1, "/source/merit");
    artifact("coverage-integration-1", "coverage.json", 5, "/source/merit");
    artifact("coverage-integration-2", "coverage.json", 7, "/source/merit");
    artifact("coverage-integration-workflows", "coverage.json", 17, "/workflow/merit");
    artifact("coverage-built-app", "coverage.json", 11, "/built/merit");
    const merged = mergeCoverage(root, artifacts).fileCoverageFor(file);
    expect(merged.s).toEqual({ 0: 46, 1: 0, 2: 2 });
    expect(merged.fnMap[0]).toEqual(callback);
    expect(merged.f[0]).toBe(5);
    expect(merged.b[0]).toEqual([3]);

    artifact("coverage-built-app", "coverage.json", 11, "/built/merit", { functionHits: 0 });
    const withUncalled = mergeCoverage(root, artifacts).fileCoverageFor(file);
    expect(withUncalled.s).toEqual({ 0: 46, 1: 0, 2: 2 });
    expect(withUncalled.f[0]).toBe(2);
    expect(withUncalled.b[2]).toEqual([0]);

    artifact("coverage-built-app", "coverage.json", 11, "/built/merit", {
      functionHits: 0,
      duplicateHits: 3,
    });
    const withCalled = mergeCoverage(root, artifacts).fileCoverageFor(file);
    expect(withCalled.s).toEqual({ 0: 46, 1: 11, 2: 2 });
    expect(withCalled.f[0]).toBe(5);
    expect(withCalled.b[2]).toEqual([7]);
    artifact("coverage-built-app", "coverage.json", 11, "/built/merit");

    artifact("coverage-packages", "app.json", 2, "/package/merit", { functionHits: 0 });
    artifact("coverage-storybook", "coverage.json", 3, "/container/merit", { functionHits: 1 });
    expect(mergeCoverage(root, artifacts).fileCoverageFor(file).s).toEqual({ 0: 46, 1: 0 });
    artifact("coverage-packages", "app.json", 2, "/package/merit");

    artifact("coverage-storybook", "coverage.json", 0, "/container/merit");
    expect(() => mergeCoverage(root, artifacts)).toThrow(
      /No matching product execution coverage from coverage-storybook/,
    );
    artifact("coverage-storybook", "coverage.json", 3, "/container/merit");

    rmSync(join(artifacts, "coverage-integration-2"), { recursive: true });
    expect(() => mergeCoverage(root, artifacts)).toThrow(/coverage-integration-2/);
    artifact("coverage-integration-2", "coverage.json", 7, "/source/merit");

    artifact("coverage-workspace-0", "coverage.json", 13, "/workspace/merit");
    const workspaceReport = join(artifacts, "coverage-workspace-0/coverage.json");
    const transform = readFileSync(workspaceReport, "utf8");
    writeFileSync(workspaceReport, `[${transform},${transform}]`);
    const withWorkspace = mergeCoverage(root, artifacts, 1).fileCoverageFor(file);
    expect(withWorkspace.s).toEqual({ 0: 72, 1: 0, 2: 2 });
    expect(() => mergeCoverage(root, artifacts, 2)).toThrow(/coverage-workspace-1/);
    rmSync(join(artifacts, "coverage-workspace-0"), { recursive: true });

    const omitted = "app/src/omitted.ts";
    writeFileSync(join(root, omitted), "export const fail = () => {};\n");
    execFileSync("git", ["-C", root, "add", omitted]);
    expect(() => mergeCoverage(root, artifacts)).toThrow(
      `Coverage is missing 1 source files:\n${omitted}`,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("detects measured score growth without relying on changed production lines", () => {
  const path = "app/src/server.ts";
  const finding = { path, name: "process", col: 1, cyclomatic: 6, line_count: 1 };
  const { risk, unmatched } = collectRisk("/repo", new Set([path]), {
    findings: [
      { ...finding, line: 18, crap: 42, coverage_source: "istanbul" },
      { ...finding, name: "unmatched", line: 25, crap: 15, coverage_source: "estimated" },
      { ...finding, name: "overload", line: 27, cyclomatic: 1, coverage_source: "estimated" },
    ],
  });

  const id = `${path} :: process #1`;
  expect(compareRisk(risk, { [id]: 30 })).toEqual([[id, { score: 42, line: 18 }]]);
  expect(compareRisk(risk, { [id]: 42 })).toEqual([]);
  expect(resolvedRisk(risk, { [id]: 44, removed: 33 })).toEqual([
    [id, 44],
    ["removed", 33],
  ]);
  expect(unmatched).toEqual([`${path}:25 unmatched`]);
});

test("reports zero measured coverage only in production functions changed by the PR", () => {
  const modified = "app/src/modified.ts";
  const added = "app/src/added.ts";
  const testFile = "app/src/modified.test.ts";
  const renamed = "app/src/renamed.ts";
  const promoted = "app/src/promoted.ts";
  const oldRenamed = "app/src/original.ts";
  const oldPromoted = "app/src/promoted.test.ts";
  const body = `function touched(input: boolean) {
  return input ? 1 : 0;
}
function untouched(input: boolean) {
  return input ? 1 : 0;
}
function partial(input: boolean) {
  return input ? 3 : 0;
}
function shortened(input: boolean) {
  console.log(input);
  return input ? 1 : 0;
}
`;
  const renamedFunction = "function original(input: boolean) { return input ? 'yes' : 'no'; }\n";
  const promotedFunction = "function promoted(input: boolean) { return input ? 'up' : 'down'; }\n";
  const { dir: root, range: prRange } = scratchDiff(
    {
      [modified]: body
        .replace("? 1 : 0", "? 2 : 0")
        .replace("? 3 : 0", "? 4 : 0")
        .replace("  console.log(input);\n", ""),
      [added]: "function added(input: boolean) { return input ? 1 : 0; }\n",
      [testFile]: "function testOnly(input: boolean) { return input ? 5 : 6; }\n",
      [renamed]: renamedFunction,
      [promoted]: promotedFunction,
    },
    {
      base: { [modified]: body, [oldRenamed]: renamedFunction, [oldPromoted]: promotedFunction },
      remove: [oldRenamed, oldPromoted],
    },
  );

  try {
    isolateGitEnv();
    const finding = {
      col: 1,
      cyclomatic: 2,
      crap: 6,
      coverage_source: "istanbul",
      coverage_pct: 0,
    };
    const report = {
      findings: [
        { ...finding, path: modified, line: 1, line_count: 3, name: "touched" },
        { ...finding, path: modified, line: 4, line_count: 3, name: "untouched" },
        {
          ...finding,
          path: modified,
          line: 7,
          line_count: 3,
          name: "partial",
          coverage_pct: 60,
          crap: 2.3,
        },
        { ...finding, path: modified, line: 10, line_count: 3, name: "shortened" },
        { ...finding, path: join(root, added), line: 1, line_count: 1, name: "added" },
        { ...finding, path: testFile, line: 1, line_count: 1, name: "testOnly" },
        { ...finding, path: renamed, line: 1, line_count: 1, name: "original" },
        { ...finding, path: promoted, line: 1, line_count: 1, name: "promoted" },
      ],
    };
    const files = new Set([modified, added, renamed, promoted]);
    expect(collectRisk(root, files, report, { prRange })).toMatchObject({
      uncovered: [
        `${added}:1 added`,
        `${modified}:1 touched`,
        `${modified}:10 shortened`,
        `${promoted}:1 promoted`,
      ],
    });
    expect(collectRisk(root, files, report)).toMatchObject({ uncovered: [] });
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { force: true, recursive: true });
  }
});

test("a new same-name function cannot use the existing function's baseline", () => {
  const path = "app/src/server.ts";
  const finding = {
    path,
    name: "(anonymous)",
    col: 1,
    cyclomatic: 6,
    line_count: 1,
    crap: 42,
    coverage_source: "istanbul",
  };

  const collect = (source: string, lines: number[]) =>
    collectRisk(
      "/repo",
      new Set([path]),
      {
        findings: lines.map((line) => ({ ...finding, line })),
      },
      { readSource: () => source },
    ).risk;

  const original = collect("one\ntwo", [1, 2]);
  const baseline = Object.fromEntries([...original].map(([key, { score }]) => [key, score]));
  const current = collect("three\none\ntwo", [1, 2, 3]);
  expect(compareRisk(current, baseline).map(([, { line }]) => line)).toEqual([1]);
});

test("an identical callback retains its baseline when a sibling improves", () => {
  const path = "app/src/server.ts";
  const finding = {
    path,
    name: "callback",
    col: 1,
    cyclomatic: 6,
    line_count: 1,
    coverage_source: "istanbul",
  };

  const collect = (firstScore: number) =>
    collectRisk(
      "/repo",
      new Set([path]),
      {
        findings: [
          { ...finding, line: 1, crap: firstScore },
          { ...finding, line: 2, crap: 42 },
        ],
      },
      { readSource: () => "same\nsame" },
    ).risk;

  const original = collect(30);
  const baseline = Object.fromEntries([...original].map(([key, { score }]) => [key, score]));
  expect(compareRisk(collect(15), baseline)).toEqual([]);
  expect(resolvedRisk(collect(15), baseline)).toHaveLength(1);
});
