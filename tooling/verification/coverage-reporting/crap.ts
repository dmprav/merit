import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import { z } from "zod";

import { REPO_ROOT } from "../../paths.ts";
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
      coverage_source: z.string().nullish(),
    }),
  ),
});

const functionId = (finding: z.infer<typeof healthReport>["findings"][number]) =>
  `${finding.path} :: ${finding.name}`;

const sourceFingerprint = (source: string, line: number, col: number, count: number) => {
  const lines = source.split("\n").slice(line - 1, line - 1 + count);
  const first = lines.shift()?.slice(col - 1) ?? "";
  return createHash("sha256")
    .update([first, ...lines.map((text) => text.trimStart())].join("\n"))
    .digest("hex")
    .slice(0, 12);
};

export const collectRisk = (
  root: string,
  files: ReadonlySet<string>,
  raw: unknown,
  readSource = (file: string) => readFileSync(join(root, file), "utf8"),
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

    // At 0% coverage the score is CC squared plus CC. Smaller functions cannot fail this gate.
    const maxScore = finding.cyclomatic * (finding.cyclomatic + 1);
    if (finding.coverage_source !== "istanbul" && maxScore >= threshold) {
      unmatched.push(`${finding.path}:${finding.line} ${finding.name}`);
    }
    if (finding.coverage_source === "istanbul" && (finding.crap ?? 0) >= threshold) {
      risk.set(`${key} #${occurrence}`, { score: finding.crap ?? 0, line: finding.line });
    }
  }
  return { risk, unmatched };
};

export const compareRisk = (risk: ReturnType<typeof collectRisk>["risk"], baseline: Baseline) =>
  [...risk].filter(([id, { score }]) => score > (baseline[id] ?? 0));

export const resolvedRisk = (risk: ReturnType<typeof collectRisk>["risk"], baseline: Baseline) =>
  Object.entries(baseline).filter(([id, score]) => score > (risk.get(id)?.score ?? 0));

const validateBaseline = (base: string | undefined, current: Baseline) => {
  if (!base) {
    return;
  }
  const ref = execFileSync("git", ["rev-parse", "--verify", `${base}^{commit}`], {
    encoding: "utf8",
  }).trim();
  const exists = execFileSync("git", ["ls-tree", "--name-only", ref, "--", baselinePath], {
    encoding: "utf8",
  }).trim();
  // The PR that introduces the baseline measures the existing source in the same coverage run.
  if (!exists) {
    return;
  }
  const previous = rules.parse(
    JSON.parse(execFileSync("git", ["show", `${ref}:${baselinePath}`], { encoding: "utf8" })),
  );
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

  const { risk, unmatched } = collectRisk(REPO_ROOT, files, health);
  const snapshot = Object.fromEntries([...risk].map(([id, { score }]) => [id, score]));
  writeFileSync(join(output, "crap-findings.json"), `${JSON.stringify(snapshot, null, 2)}\n`);

  const baseline = rules.parse(JSON.parse(readFileSync(join(REPO_ROOT, baselinePath), "utf8")));
  validateBaseline(process.env.PR_BASE_SHA, baseline);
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
  if (regressions.length > 0 || unmatched.length > 0 || resolved.length > 0) {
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
