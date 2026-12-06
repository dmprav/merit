import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import { z } from "zod";

import { sha256HexSync } from "@merit/crypto/node";

import { runGit } from "../../git.ts";
import { REPO_ROOT } from "../../paths.ts";
import { isProductCoveragePath } from "../coverage.ts";
import { readChangedFiles } from "../verification-record.ts";
import { writeMergedCoverage } from "./merge.ts";

const threshold = 30;
const baselinePath = "tooling/verification/coverage-reporting/crap-baseline.json";
const rules = z.record(z.string(), z.number().min(threshold));

type Baseline = z.infer<typeof rules>;

const healthReport = z.object({
  findings: z.array(
    z.object({
      path: z.string(),
      name: z.string(),
      line: z.number(),
      col: z.number(),
      line_count: z.number(),
      cyclomatic: z.number(),
      crap: z.number().nullish(),
      coverage_pct: z.number().min(0).max(100).nullish(),
      coverage_source: z.string().nullish(),
    }),
  ),
});

type Finding = z.infer<typeof healthReport>["findings"][number];

const functionId = ({ path, name }: Finding) => `${path} :: ${name}`;

const functionLocation = ({ path, line, name }: Finding) => `${path}:${line} ${name}`;

const sourceFingerprint = (source: string, line: number, col: number, count: number) => {
  const lines = source.split("\n").slice(line - 1, line - 1 + count);
  const first = lines.shift()?.slice(col - 1) ?? "";
  return sha256HexSync([first, ...lines.map((text) => text.trimStart())].join("\n")).slice(0, 12);
};

const readChangedHunks = (root: string, range: string, path: string) => {
  const patch = runGit(root, [
    "--literal-pathspecs",
    "diff",
    "--follow",
    "--find-renames",
    "--raw",
    "-z",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--text",
    "--unified=0",
    "--inter-hunk-context=0",
    range,
    "--",
    path,
  ]);
  // The NUL-delimited raw record gives the original path of a rename.
  const [metadata, previousPath] = patch.split("\0", 2);
  if (/ R\d+$/u.test(metadata ?? "") && previousPath && !isProductCoveragePath(previousPath)) {
    return null;
  }
  return Array.from(
    patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gmu),
    ([, start, count]) => ({
      start: Number(start),
      count: Number(count ?? 1),
    }),
  );
};

const isUncoveredChange = (
  finding: Finding,
  hunks: ReturnType<typeof readChangedHunks> | undefined,
) => {
  if (finding.coverage_source !== "istanbul" || finding.coverage_pct !== 0 || hunks === undefined) {
    return false;
  }
  if (hunks === null) {
    return true;
  }
  const end = finding.line + finding.line_count;
  return hunks.some(({ start, count }) => {
    // A deletion has no HEAD line. Its gap must fall inside the function.
    if (count === 0) {
      return finding.line <= start && start + 1 < end;
    }
    return start < end && finding.line < start + count;
  });
};

const collectUncovered = (
  root: string,
  files: ReadonlySet<string>,
  findings: Finding[],
  range: string | undefined,
) => {
  if (!range) {
    return [];
  }
  const changed = new Map(
    readChangedFiles(root, range)
      .filter(({ path, status }) => status !== "deleted" && files.has(path))
      .map(({ path }) => [path, readChangedHunks(root, range, path)] as const),
  );

  return findings
    .filter((finding) => isUncoveredChange(finding, changed.get(finding.path)))
    .map(functionLocation);
};

export const collectRisk = (
  root: string,
  files: ReadonlySet<string>,
  raw: unknown,
  {
    prRange,
    readSource = (file: string) => readFileSync(join(root, file), "utf8"),
  }: { prRange?: string; readSource?: (file: string) => string } = {},
) => {
  const findings = healthReport
    .parse(raw)
    .findings.map((finding) => ({
      ...finding,
      path: isAbsolute(finding.path) ? relative(root, finding.path) : finding.path,
    }))
    .filter((finding) => files.has(finding.path))
    .toSorted((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.col - b.col);

  const duplicates = new Map<string, number>();
  for (const finding of findings) {
    const id = functionId(finding);
    duplicates.set(id, (duplicates.get(id) ?? 0) + 1);
  }
  const occurrences = new Map<string, number>();
  const risk = new Map<string, { score: number; line: number }>();
  const unmatched: string[] = [];
  for (const finding of findings) {
    const id = functionId(finding);
    const fingerprint =
      (duplicates.get(id) ?? 0) > 1
        ? ` @${sourceFingerprint(readSource(finding.path), finding.line, finding.col, finding.line_count)}`
        : "";
    const key = `${id}${fingerprint}`;
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);

    // At 0% coverage the score is CC squared plus CC.
    const maxScore = finding.cyclomatic * (finding.cyclomatic + 1);
    if (finding.coverage_source !== "istanbul" && maxScore >= threshold) {
      unmatched.push(functionLocation(finding));
    }
    if (finding.coverage_source === "istanbul" && (finding.crap ?? 0) >= threshold) {
      risk.set(`${key} #${occurrence}`, { score: finding.crap ?? 0, line: finding.line });
    }
  }
  return { risk, unmatched, uncovered: collectUncovered(root, files, findings, prRange) };
};

export const compareRisk = (risk: ReturnType<typeof collectRisk>["risk"], baseline: Baseline) =>
  [...risk].filter(([id, { score }]) => score > (baseline[id] ?? 0));

export const resolvedRisk = (risk: ReturnType<typeof collectRisk>["risk"], baseline: Baseline) =>
  Object.entries(baseline).filter(([id, score]) => score > (risk.get(id)?.score ?? 0));

const validateBaseline = (base: string | undefined, current: Baseline) => {
  if (!base) {
    return;
  }
  const ref = runGit(REPO_ROOT, ["rev-parse", "--verify", `${base}^{commit}`]).trim();
  const exists = runGit(REPO_ROOT, ["ls-tree", "--name-only", ref, "--", baselinePath]).trim();
  // The PR that introduces the baseline measures the existing source in the same coverage run.
  if (!exists) {
    return;
  }
  const previous = rules.parse(JSON.parse(runGit(REPO_ROOT, ["show", `${ref}:${baselinePath}`])));
  const raised = Object.entries(current).filter(([id, score]) => score > (previous[id] ?? 0));
  if (raised.length > 0) {
    throw new Error(
      `The CRAP baseline grew:\n${raised.map(([id, score]) => `${id}: ${score}`).join("\n")}`,
    );
  }
};

const run = (input: string, output: string) => {
  mkdirSync(output, { recursive: true });
  const workspaceShards = z
    .array(z.string())
    .nonempty()
    .parse(JSON.parse(process.env.WORKSPACE_COVERAGE_SHARDS ?? "[]"));
  const files = writeMergedCoverage(REPO_ROOT, input, output, workspaceShards.length);
  const fallow = spawnSync(
    join(REPO_ROOT, "node_modules/.bin/fallow"),
    [
      "health",
      "--complexity",
      "--production",
      "--no-cache",
      "--format=json",
      // Include all functions so same-name identities don't shift at the reporting threshold.
      "--max-crap=1",
      "--coverage",
      join(output, "coverage-final.json"),
    ],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (fallow.status !== 0 && fallow.status !== 1) {
    throw new Error(`Fallow failed: ${fallow.error?.message ?? fallow.stderr}`);
  }

  const health = healthReport
    .extend({
      summary: z.object({
        functions_analyzed: z.number().positive(),
        istanbul_matched: z.number().positive(),
        max_crap_threshold: z.literal(1),
      }),
    })
    .parse(JSON.parse(fallow.stdout));
  if (health.findings.length !== health.summary.functions_analyzed) {
    throw new Error("Fallow returned an incomplete measured function scan.");
  }

  const base = process.env.PR_BASE_SHA;
  const { risk, unmatched, uncovered } = collectRisk(REPO_ROOT, files, health, {
    prRange: base ? `${base}...HEAD` : undefined,
  });
  const snapshot = Object.fromEntries([...risk].map(([id, { score }]) => [id, score]));
  writeFileSync(join(output, "crap-findings.json"), `${JSON.stringify(snapshot, null, 2)}\n`);

  const baseline = rules.parse(JSON.parse(readFileSync(join(REPO_ROOT, baselinePath), "utf8")));
  validateBaseline(base, baseline);
  const regressions = compareRisk(risk, baseline);
  const resolved = resolvedRisk(risk, baseline);
  for (const [id, { score, line }] of regressions) {
    console.error(`${id} (line ${line}): ${score}, baseline ${baseline[id] ?? "none"}`);
  }
  console.log(`${risk.size} measured CRAP findings at or above ${threshold}.`);

  if (resolved.length > 0) {
    console.error(
      `Reduce ${resolved.length} baseline entries using crap-findings.json:\n${resolved.map(([id]) => id).join("\n")}`,
    );
  }

  if (unmatched.length > 0) {
    console.error(
      `Missing function coverage for ${unmatched.length} functions:\n${unmatched.join("\n")}`,
    );
  }
  if (uncovered.length > 0) {
    console.error(
      `Changed production functions with 0% measured coverage (${uncovered.length}):\n${uncovered.join("\n")}`,
    );
  }
  if (
    regressions.length > 0 ||
    unmatched.length > 0 ||
    resolved.length > 0 ||
    uncovered.length > 0
  ) {
    process.exitCode = 1;
  }
};

if (import.meta.main) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    throw new Error("Usage: crap.ts <coverage artifacts directory> <reports directory>");
  }
  run(input, output);
}
