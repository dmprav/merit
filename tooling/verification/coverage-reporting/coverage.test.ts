import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vite-plus/test";

import { collectRisk, compareRisk, resolvedRisk } from "./crap.ts";
import { mergeCoverage } from "./merge.ts";

test("merges shard and browser hits by repository path and rejects omitted source", () => {
  const root = mkdtempSync(join(tmpdir(), "merit-coverage-"));
  const file = "app/src/server.ts";
  const point = { line: 1, column: 0 };
  const range = { start: point, end: { ...point, column: 6 } };
  const artifacts = join(root, "artifacts");

  const artifact = (name: string, report: string, hits: number, checkout: string) => {
    const directory = join(artifacts, name);
    const path = `${checkout}/${file}`;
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
              name === "coverage-built-app"
                ? { start: point, end: { line: 4, column: 0 } }
                : { start: { line: 2, column: 2 }, end: { line: 2, column: 8 } },
          },
          fnMap: {},
          branchMap: {},
          s: { 0: hits, 1: name === "coverage-built-app" ? hits : 0 },
          f: {},
          b: {},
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
    artifact("coverage-built-app", "coverage.json", 11, "/built/merit");
    expect(mergeCoverage(root, artifacts).fileCoverageFor(file).s).toEqual({ 0: 29, 1: 0 });

    artifact("coverage-storybook", "coverage.json", 0, "/container/merit");
    expect(() => mergeCoverage(root, artifacts)).toThrow(
      /No product execution coverage.*coverage-storybook/,
    );
    artifact("coverage-storybook", "coverage.json", 3, "/container/merit");

    rmSync(join(artifacts, "coverage-integration-2"), { recursive: true });
    expect(() => mergeCoverage(root, artifacts)).toThrow(/coverage-integration-2/);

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
      () => source,
    ).risk;

  const original = collect("one\ntwo", [1, 2]);
  const baseline = Object.fromEntries([...original].map(([key, { score }]) => [key, score]));
  const current = collect("three\none\ntwo", [1, 2, 3]);
  expect(compareRisk(current, baseline).map(([, { line }]) => line)).toEqual([1]);
});
