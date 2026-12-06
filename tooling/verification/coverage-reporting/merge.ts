import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import {
  createCoverageMap,
  type FileCoverage,
  type FileCoverageData,
  type FunctionMapping,
  type Location,
} from "@vitest/istanbul-lib-coverage";
import { z } from "zod";

import { runGit } from "../../git.ts";
import { isProductCoveragePath } from "../coverage.ts";
import { coveragePackageDirectories, packageCoverageName } from "./stage.ts";

const productCoverageFiles = (root: string) =>
  runGit(root, ["ls-files", "-z", "--", "app", "capabilities", "foundation", "interfaces"])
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

type Observation = { producer: string; coverage: FileCoverageData };

const inventoryProducer = "coverage-integration-0";
const workflowProducer = "coverage-integration-workflows";

const functionRange = (fn: FunctionMapping) =>
  JSON.stringify([fn.decl, fn.loc.start, fn.loc.end.line]);

const positionOrder = (a: Location, b: Location) => a.line - b.line || a.column - b.column;

const restoreFunctionLocations = (record: FileCoverageData, inventory: FileCoverageData) => {
  const original = Object.values(inventory.fnMap);
  for (const [id, fn] of Object.entries(record.fnMap)) {
    if (!/^_temp\d*$/u.test(fn.name)) {
      continue;
    }
    // The React compiler can hoist a callback and map its temporary name inside
    // the original declaration. Require one source callback with the same end.
    const candidates = original.filter(
      (source) =>
        positionOrder(source.decl.start, fn.decl.start) <= 0 &&
        positionOrder(fn.decl.start, source.loc.start) <= 0 &&
        source.loc.end.line === fn.loc.end.line &&
        source.loc.end.column === fn.loc.end.column,
    );
    const [candidate] = candidates;
    if (candidates.length === 1 && candidate) {
      record.fnMap[id] = candidate;
    }
  }
};

const addHits = <Location>(
  metadata: Record<string, Location>,
  counts: Record<string, number>,
  otherMetadata: Record<string, Location>,
  otherCounts: Record<string, number>,
  locationKey: (location: Location) => string,
) => {
  const byLocation = new Map<string, number>();
  for (const [id, location] of Object.entries(otherMetadata)) {
    const key = locationKey(location);
    byLocation.set(key, (byLocation.get(key) ?? 0) + (otherCounts[id] ?? 0));
  }
  let observed = false;
  for (const [id, location] of Object.entries(metadata)) {
    const hits = byLocation.get(locationKey(location)) ?? 0;
    counts[id] = (counts[id] ?? 0) + hits;
    observed ||= hits > 0;
  }
  return observed;
};

const addBranchHits = (target: FileCoverage, other: FileCoverageData) => {
  const branches = new Map<string, number[]>();
  for (const [id, branch] of Object.entries(other.branchMap)) {
    const key = JSON.stringify(branch);
    const previous = branches.get(key);
    branches.set(key, other.b[id]?.map((count, index) => count + (previous?.[index] ?? 0)) ?? []);
  }
  for (const [id, branch] of Object.entries(target.branchMap)) {
    const hits = branches.get(JSON.stringify(branch));
    if (hits) {
      target.b[id] = target.b[id]?.map((count, index) => count + (hits[index] ?? 0)) ?? [];
    }
  }
};

const removePhantomBuiltAppHits = (coverage: FileCoverageData) => {
  const functions = Object.entries(coverage.fnMap)
    .map(([id, fn]) => ({ loc: fn.loc, hits: coverage.f[id] }))
    .sort(
      (a, b) =>
        positionOrder(b.loc.start, a.loc.start) ||
        a.loc.end.line - b.loc.end.line ||
        (a.loc.end.column ?? Infinity) - (b.loc.end.column ?? Infinity) ||
        (b.hits ?? 0) - (a.hits ?? 0),
    );

  // Bundle remapping can assign hits inside a function that was never called.
  // Leave enclosing statements and ranges with ambiguous endpoints alone.
  const uncalled = (range: FunctionMapping["loc"]) => {
    const owner = functions.find(
      ({ loc }) =>
        positionOrder(loc.start, range.start) <= 0 &&
        (range.end.line < loc.end.line ||
          (range.end.line === loc.end.line &&
            (range.end.column == null ||
              loc.end.column == null ||
              range.end.column <= loc.end.column))),
    );
    return (
      owner?.hits === 0 &&
      (range.end.line < owner.loc.end.line ||
        (range.end.column != null && owner.loc.end.column != null))
    );
  };

  for (const [id, range] of Object.entries(coverage.statementMap)) {
    if (coverage.s[id] && uncalled(range)) {
      coverage.s[id] = 0;
    }
  }
  for (const [id, branch] of Object.entries(coverage.branchMap)) {
    const hits = coverage.b[id];
    if (hits?.some((count) => count > 0) && uncalled(branch.loc)) {
      coverage.b[id] = hits.map(() => 0);
    }
  }
};

const addFileHits = (
  target: FileCoverage,
  { producer, coverage: other }: Observation,
  lines: string[],
) => {
  if (producer === "coverage-built-app") {
    normalizeFunctions(other, lines);
    removePhantomBuiltAppHits(other);
  }

  // A hit on an enclosing bundled range does not establish that a statement ran.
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

const readReports = (
  observations: Map<string, Observation[]>,
  files: ReadonlySet<string>,
  input: string,
  producer: string,
  names: string[],
) => {
  const directory = join(input, producer);
  const sourceRoot = readFileSync(join(directory, "root.txt"), "utf8").trim();
  if (!isAbsolute(sourceRoot)) {
    throw new Error(`Invalid checkout root in ${directory}: ${sourceRoot}`);
  }

  for (const name of names) {
    const report: unknown = JSON.parse(readFileSync(join(directory, name), "utf8"));
    const records = z
      .array(z.record(z.string(), z.unknown()))
      .parse(Array.isArray(report) ? report : [report]);
    for (const record of records) {
      for (const [path, coverage] of Object.entries(record)) {
        const file = relative(sourceRoot, path);
        if (!files.has(file)) {
          continue;
        }
        const observation = { producer, coverage: { ...fileCoverage.parse(coverage), path: file } };
        const existing = observations.get(file) ?? [];
        existing.push(observation);
        observations.set(file, existing);
      }
    }
  }
};

const hasHits = ({ coverage }: Observation) => Object.values(coverage.s).some((count) => count > 0);

const chooseReference = (records: Observation[], inventory: Observation) => {
  const source = records.filter(
    (record) =>
      record.producer !== "coverage-built-app" &&
      record.producer !== workflowProducer &&
      !record.producer.startsWith("coverage-workspace-"),
  );
  // Loading a component can record module hits in a React Compiler map without
  // rendering it. Prefer a source map from a run that executed a function.
  return (
    source.find(({ coverage }) => Object.values(coverage.f).some((count) => count > 0)) ??
    source.find(hasHits) ??
    inventory
  );
};

const mergeObservations = (root: string, observations: ReadonlyMap<string, Observation[]>) => {
  const map = createCoverageMap();
  const measured = new Set<string>();
  for (const [file, records] of observations) {
    const inventory = records.find(({ producer }) => producer === inventoryProducer);
    if (!inventory) {
      throw new Error(`No source locations for ${file}`);
    }
    for (const record of records) {
      restoreFunctionLocations(record.coverage, inventory.coverage);
    }
    const reference = chooseReference(records, inventory);
    map.addFileCoverage(reference.coverage);
    const target = map.fileCoverageFor(file);
    const lines = readFileSync(join(root, file), "utf8").split("\n");
    normalizeFunctions(target, lines);
    for (const record of records) {
      const hits = record === reference ? hasHits(record) : addFileHits(target, record, lines);
      if (hits) {
        measured.add(record.producer);
      }
    }
  }
  return { map, measured };
};

export const mergeCoverage = (root: string, input: string, workspaceShards = 0) => {
  const files = new Set(productCoverageFiles(root));
  const workflows = new Set([...files].filter((file) => file.endsWith(".workflow.ts")));
  const observations = new Map<string, Observation[]>();
  const reports = {
    "coverage-packages": coveragePackageDirectories(root).map(packageCoverageName),
    [inventoryProducer]: ["coverage.json"],
    "coverage-integration-1": ["coverage.json"],
    "coverage-integration-2": ["coverage.json"],
    [workflowProducer]: ["coverage.json"],
    "coverage-storybook": ["coverage.json"],
    "coverage-built-app": ["coverage.json"],
    ...Object.fromEntries(
      Array.from({ length: workspaceShards }, (_, index) => [
        `coverage-workspace-${index}`,
        ["coverage.json"],
      ]),
    ),
  };

  const unexpected = readdirSync(input).filter((name) => !Object.hasOwn(reports, name));
  if (unexpected.length > 0) {
    throw new Error(`Unexpected coverage producers: ${unexpected.join(", ")}`);
  }
  for (const [producer, names] of Object.entries(reports)) {
    readReports(
      observations,
      producer === workflowProducer ? workflows : files,
      input,
      producer,
      names,
    );
  }

  const missing = [...files].filter(
    (file) => !observations.get(file)?.some(({ producer }) => producer === inventoryProducer),
  );
  if (missing.length > 0) {
    throw new Error(`Coverage is missing ${missing.length} source files:\n${missing.join("\n")}`);
  }

  const { map, measured } = mergeObservations(root, observations);
  const unmeasured = Object.keys(reports).filter((producer) => !measured.has(producer));
  if (unmeasured.length > 0) {
    throw new Error(`No matching product execution coverage from ${unmeasured.join(", ")}`);
  }
  return map;
};

const normalizeFunctions = ({ fnMap, f }: Pick<FileCoverage, "fnMap" | "f">, lines: string[]) => {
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

export const writeMergedCoverage = (
  root: string,
  input: string,
  output: string,
  workspaceShards: number,
) => {
  const map = mergeCoverage(root, input, workspaceShards);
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
