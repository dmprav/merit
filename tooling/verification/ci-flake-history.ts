import { z } from "zod";

import { parseCliArgs, parseWholeNumber } from "../cli.ts";
import { actions, readGitHubHistory, readHistoryLog } from "./ci-flake-github.ts";
import { readTestFindings, type TestFinding } from "./ci-flake-logs.ts";

const runsSchema = z.array(
  z.object({
    databaseId: z.number(),
    event: z.string(),
    headBranch: z.string(),
    headSha: z.string(),
  }),
);
const jobSchema = z.object({
  id: z.number(),
  name: z.string(),
  head_sha: z.string(),
  run_attempt: z.number().int().positive(),
  conclusion: z.string().nullable(),
});
const pagesSchema = z.array(z.object({ jobs: z.array(jobSchema) }));

type Run = z.infer<typeof runsSchema>[number];

type Job = z.infer<typeof jobSchema>;

type Observation = TestFinding & { job: string };

export type FlakeRow = {
  job: string;
  test: string;
  prFlakes: number;
  mainFailures: number;
  browsers: Set<string>;
};

export const parseHistoryJobs = (raw: unknown, sha: string): Job[] =>
  pagesSchema
    .parse(raw)
    .flatMap((page) => page.jobs)
    .filter((job) => job.head_sha === sha);

const branchKind = (run: Run) =>
  run.event === "pull_request" || run.event === "pull_request_target"
    ? "pr"
    : run.headBranch === "main"
      ? "main"
      : undefined;

const failed = ({ conclusion }: Job) => conclusion === "failure" || conclusion === "timed_out";

const jobLevelFinding: TestFinding = { kind: "failed", test: "(job failure)" };

const countableFindings = (tests: TestFinding[], countFailedTests: boolean) => {
  if (!countFailedTests) {
    return tests.filter((finding) => finding.kind === "flaky");
  }
  return tests.some((finding) => finding.kind === "failed") ? tests : [...tests, jobLevelFinding];
};

const latestSuccesses = (jobs: readonly Job[]) => {
  const attempts = new Map<string, number>();
  for (const job of jobs) {
    if (job.conclusion === "success") {
      attempts.set(job.name, Math.max(attempts.get(job.name) ?? 0, job.run_attempt));
    }
  }
  return attempts;
};

const collectObservations = (
  kind: "pr" | "main",
  jobs: readonly Job[],
  readLog: (jobId: number) => string | undefined,
): Observation[] => {
  const successes = latestSuccesses(jobs);
  return jobs.flatMap((job) => {
    const jobFailed = failed(job);
    if (!jobFailed && job.conclusion !== "success") {
      return [];
    }
    const laterSuccess = (successes.get(job.name) ?? 0) > job.run_attempt;
    const name = job.name.replace(/ \((?:\d+\/\d+|workflows)\)$/, "");
    const log = readLog(job.id);
    const tests = log ? readTestFindings(log) : [];
    const countFailedTests = jobFailed && (kind === "main" || laterSuccess);
    return countableFindings(tests, countFailedTests).map((finding) => ({ ...finding, job: name }));
  });
};

export const recordFlakeHistory = (
  totals: Map<string, FlakeRow>,
  run: Run,
  jobs: readonly Job[],
  readLog: (jobId: number) => string | undefined,
) => {
  const kind = branchKind(run);
  if (!kind) {
    return;
  }
  const counted = new Set<string>();
  for (const finding of collectObservations(kind, jobs, readLog)) {
    const { job, test, browser } = finding;
    const key = JSON.stringify([job, test]);
    const row = totals.get(key) ?? {
      job,
      test,
      prFlakes: 0,
      mainFailures: 0,
      browsers: new Set<string>(),
    };
    if (browser) {
      row.browsers.add(browser);
    }
    if (!counted.has(key)) {
      row[kind === "pr" ? "prFlakes" : "mainFailures"] += 1;
      counted.add(key);
    }
    totals.set(key, row);
  }
};

const HISTORY_USAGE = "Usage: vp run ci:flake-history [run-count]";

export const parseHistoryArgs = (args: readonly string[]): number => {
  const { positionals } = parseCliArgs(args, {
    options: {},
    usage: HISTORY_USAGE,
    allowPositionals: true,
  });
  const [raw, extra] = positionals;
  if (extra !== undefined) {
    throw new Error(`Unexpected argument "${extra}".\n${HISTORY_USAGE}`);
  }
  return raw === undefined ? 100 : parseWholeNumber(raw, "[run-count]");
};

const recordRun = async (run: Run, totals: Map<string, FlakeRow>) => {
  const raw = await readGitHubHistory(
    `Verify run ${run.databaseId} jobs`,
    "api",
    "--paginate",
    "--slurp",
    `${actions}/runs/${run.databaseId}/jobs?filter=all&per_page=100`,
  );
  const jobs = parseHistoryJobs(JSON.parse(raw), run.headSha).filter(
    (job) => failed(job) || job.conclusion === "success",
  );
  const logs = new Map<number, string | undefined>();
  for (const job of jobs) {
    logs.set(job.id, await readHistoryLog(job.id));
  }
  recordFlakeHistory(totals, run, jobs, (id) => logs.get(id));
};

const printHistory = (runs: readonly Run[], totals: Map<string, FlakeRow>) => {
  const relevant = runs.filter(branchKind);
  const pr = relevant.filter((run) => branchKind(run) === "pr").length;
  console.log(`Last ${runs.length} completed Verify runs (${pr} PR, ${relevant.length - pr} main)`);
  console.log("PR flakes\tMain failures\tJob\tTest signature\tBrowsers");

  const count = (row: FlakeRow) => row.prFlakes + row.mainFailures;

  for (const row of [...totals.values()].sort(
    (a, b) => count(b) - count(a) || a.job.localeCompare(b.job) || a.test.localeCompare(b.test),
  )) {
    const browsers = [...row.browsers].sort().join(", ") || "—";
    console.log([row.prFlakes, row.mainFailures, row.job, row.test, browsers].join("\t"));
  }
};

const reportHistory = async () => {
  const limit = parseHistoryArgs(process.argv.slice(2));
  const raw = await readGitHubHistory(
    "List Verify runs",
    "run",
    "list",
    "--workflow",
    "verify.yml",
    "--status",
    "completed",
    "--limit",
    String(limit),
    "--json",
    "databaseId,event,headBranch,headSha",
  );
  const runs = runsSchema.parse(JSON.parse(raw));
  const totals = new Map<string, FlakeRow>();
  const queue = runs.filter(branchKind);
  const total = queue.length;
  let scanned = 0;

  const scan = async () => {
    let run = queue.shift();
    while (run) {
      await recordRun(run, totals);
      scanned += 1;
      if (scanned % 10 === 0 || scanned === total) {
        console.error(`Scanned ${scanned}/${total} Verify runs.`);
      }
      run = queue.shift();
    }
  };

  await Promise.all(Array.from({ length: Math.min(8, total) }, scan));
  printHistory(runs, totals);
};

if (import.meta.main) {
  await reportHistory();
}
