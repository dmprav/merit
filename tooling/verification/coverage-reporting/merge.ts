import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import {
  createCoverageMap,
  type CoverageMap,
  type FileCoverage,
  type FileCoverageData,
  type FunctionMapping,
} from "@vitest/istanbul-lib-coverage";
import { z } from "zod";

import { isProductCoveragePath } from "../coverage.ts";
import { coveragePackageDirectories, packageCoverageName } from "./stage.ts";

export const productCoverageFiles = (root: string) =>
  execFileSync("git", ["ls-files", "-z", "--", "app", "capabilities", "foundation", "interfaces"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(isProductCoveragePath);

const coverageFields = z.object({
  path: z.string(),
  statementMap: z.record(z.string(), z.unknown()),
  fnMap: z.record(z.string(), z.unknown()),
  branchMap: z.record(z.string(), z.unknown()),
  s: z.record(z.string(), z.number()),
  f: z.record(z.string(), z.number()),
  b: z.record(z.string(), z.array(z.number())),
});

const fileCoverage = z.custom<FileCoverageData>((value) => coverageFields.safeParse(value).success);

const functionRange = (fn: FunctionMapping) =>
  JSON.stringify([fn.decl, fn.loc.start, fn.loc.end.line]);

const addHits = <Location>(
  metadata: Record<string, Location>,
  counts: Record<string, number>,
  otherMetadata: Record<string, Location>,
  otherCounts: Record<string, number>,
  locationKey: (location: Location) => string,
) => {
  const byLocation = new Map(
    Object.entries(otherMetadata).map(([id, location]) => [
      locationKey(location),
      otherCounts[id] ?? 0,
    ]),
  );
  let observed = false;
  for (const [id, location] of Object.entries(metadata)) {
    const hits = byLocation.get(locationKey(location)) ?? 0;
    counts[id] = (counts[id] ?? 0) + hits;
    observed ||= hits > 0;
  }
  return observed;
};

const addBranchHits = (target: FileCoverage, other: FileCoverageData) => {
  const branches = new Map(
    Object.entries(other.branchMap).map(([id, branch]) => [JSON.stringify(branch), other.b[id]]),
  );
  for (const [id, branch] of Object.entries(target.branchMap)) {
    const hits = branches.get(JSON.stringify(branch));
    if (hits) {
      target.b[id] = target.b[id]?.map((count, index) => count + (hits[index] ?? 0)) ?? [];
    }
  }
};

const addFileHits = (target: FileCoverage, other: FileCoverageData) => {
  // The source inventory defines the denominator. A hit on an enclosing bundled
  // range does not establish that the source statement ran.
  const observed = addHits(
    target.statementMap,
    target.s,
    other.statementMap,
    other.s,
    JSON.stringify,
  );
  addHits(target.fnMap, target.f, other.fnMap, other.f, functionRange);
  addBranchHits(target, other);
  return observed;
};

const addReports = (
  map: CoverageMap,
  files: ReadonlySet<string>,
  directory: string,
  names: string[],
  inventory: boolean,
) => {
  const sourceRoot = readFileSync(join(directory, "root.txt"), "utf8").trim();
  if (!isAbsolute(sourceRoot)) {
    throw new Error(`Invalid checkout root in ${directory}: ${sourceRoot}`);
  }

  let observed = false;
  for (const name of names) {
    const report = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(readFileSync(join(directory, name), "utf8")));
    for (const [path, coverage] of Object.entries(report)) {
      const file = relative(sourceRoot, path);
      if (!files.has(file)) {
        continue;
      }
      const record = fileCoverage.parse(coverage);
      if (inventory) {
        map.addFileCoverage({ ...record, path: file });
      }
      const hits = inventory
        ? Object.values(record.s).some((count) => count > 0)
        : addFileHits(map.fileCoverageFor(file), record);
      observed ||= hits;
    }
  }
  if (!observed) {
    throw new Error(`No product execution coverage in ${directory}`);
  }
};

export const mergeCoverage = (root: string, input: string) => {
  const map = createCoverageMap();
  const files = new Set(productCoverageFiles(root));
  addReports(map, files, join(input, "coverage-integration-0"), ["coverage.json"], true);
  const reported = new Set(map.files());
  const missing = [...files].filter((file) => !reported.has(file));
  if (missing.length > 0) {
    throw new Error(`Coverage is missing ${missing.length} source files:\n${missing.join("\n")}`);
  }

  const reports = {
    "coverage-packages": coveragePackageDirectories(root).map(packageCoverageName),
    "coverage-storybook": ["coverage.json"],
    "coverage-integration-1": ["coverage.json"],
    "coverage-integration-2": ["coverage.json"],
    "coverage-built-app": ["coverage.json"],
  };

  const unexpected = readdirSync(input).filter(
    (name) => name !== "coverage-integration-0" && !Object.hasOwn(reports, name),
  );
  if (unexpected.length > 0) {
    throw new Error(`Unexpected coverage producers: ${unexpected.join(", ")}`);
  }
  for (const [producer, names] of Object.entries(reports)) {
    addReports(map, files, join(input, producer), names, false);
  }
  return map;
};

const normalizeFunctions = ({ fnMap, f }: FileCoverage, lines: string[]) => {
  const declarations = new Map<string, string>();
  for (const [id, fn] of Object.entries(fnMap)) {
    // Vitest appends counters to duplicate names. Fallow matches the source spelling.
    const name = fn.name.replace(/_\d+$/u, "");
    const { line, column } = fn.decl.start;
    const sourceName = lines[line - 1]?.slice(column).match(/^[\w$]+/u)?.[0];
    if (name === sourceName) {
      fn.name = name;
    }

    // A built source map can omit the end column that Vitest knows for the same function.
    const key = functionRange(fn);
    const previous = declarations.get(key);
    const existing = previous === undefined ? undefined : fnMap[previous];
    if (previous === undefined || existing === undefined) {
      declarations.set(key, id);
      continue;
    }

    const [keep, drop] = Number.isFinite(existing.loc.end.column) ? [previous, id] : [id, previous];
    f[keep] = (f[keep] ?? 0) + (f[drop] ?? 0);
    delete f[drop];
    delete fnMap[drop];
    declarations.set(key, keep);
  }
};

export const writeMergedCoverage = (root: string, input: string, output: string) => {
  const map = mergeCoverage(root, input);
  for (const file of map.files()) {
    const lines = readFileSync(join(root, file), "utf8").split("\n");
    normalizeFunctions(map.fileCoverageFor(file), lines);
  }
  const summary = Object.fromEntries(
    map
      .files()
      .sort()
      .map((file) => [file, map.fileCoverageFor(file).toSummary()]),
  );
  writeFileSync(join(output, "coverage-final.json"), JSON.stringify(map.toJSON()));
  writeFileSync(
    join(output, "coverage-summary.json"),
    JSON.stringify({ total: map.getCoverageSummary(), ...summary }),
  );
  console.log(`Merged execution coverage for ${map.files().length} production source files.`);
  return new Set(map.files());
};
