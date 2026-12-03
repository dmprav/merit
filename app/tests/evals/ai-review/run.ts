import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { openCheckpoint } from "@merit/evals/checkpoint";
import { fingerprint } from "@merit/evals/fingerprint";
import { MAX_TRIALS, remainingTrials, trialCount } from "@merit/evals/report";
import {
  aiReviewInput,
  aiReviewInstructions,
  aiReviewOutputJsonSchema,
} from "@merit/reviews/domain";

import { reviewCases, selectCases } from "./cases";
import { liveSubject, type ReviewReport } from "./review-report";
import { calibrateVerifier, liveReviewer, runTrial, scriptedReviewer } from "./trial";

const usage =
  "Usage: vp run eval ai-review [anthropic|openai MODEL] [--case ID] [--partition core|adversarial|held-out] [--trials N] [--list]";
const repository = fileURLToPath(new URL("../../../../", import.meta.url));

const sourceContents = (paths: string[]) =>
  paths.map((path) => [path, readFileSync(join(repository, path), "utf8")]);

const setupReport = async (
  subject: ReviewReport["subject"],
  selected: ReturnType<typeof selectCases>,
  trials: number,
) => {
  const cases = selected.map(({ material, criteria, ...item }) => ({
    ...item,
    input: aiReviewInput(material, criteria),
  }));
  const [first] = cases;
  if (!first) {
    throw new Error("An AI review eval requires at least one case.");
  }
  const calibration = await calibrateVerifier(first.input);
  const report: ReviewReport = {
    version: 1,
    startedAt: new Date().toISOString(),
    head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf8" }).trim(),
    casesHash: fingerprint({
      cases,
      sources: sourceContents([
        "app/tests/evals/ai-review/trial.ts",
        "capabilities/reviews/business/src/domain/ai-review.ts",
        "capabilities/reviews/business/src/domain/reviews.ts",
        "foundation/money/src/index.ts",
      ]),
    }),
    subjectHash: fingerprint({
      subject,
      instructions: aiReviewInstructions,
      schema: aiReviewOutputJsonSchema,
      sources: sourceContents([
        "app/src/server/ai-reviewer.server.ts",
        "app/src/server/provider-request.server.ts",
        "app/src/server/ai-provider-attempt.server.ts",
        "app/src/server/runtime-config.server.ts",
        "app/src/server/bounded-body.server.ts",
        "capabilities/organizations/business/src/domain/provider-spend.ts",
        "capabilities/reviews/business/src/domain/ai-review-prompt.ts",
      ]),
    }),
    complete: false,
    subject,
    calibration,
    selected: cases.map(({ id }) => id),
    cases,
    trials,
    results: [],
  };
  return { report, cases };
};

const executeRun = async (
  subject: ReviewReport["subject"],
  selected: ReturnType<typeof selectCases>,
  trials: number,
) => {
  const reviewer = subject.mode === "live" ? liveReviewer(subject) : scriptedReviewer();
  const { report, cases } = await setupReport(subject, selected, trials);
  const root = join(repository, ".tmp", "evals", "ai-review");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(mkdtempSync(join(root, `${subject.mode}-`)), "report.json");
  const checkpoint = await openCheckpoint(path, { initial: report });
  console.log(`Report: ${path}`);
  console.log(`Running ${cases.length} AI review cases × ${trials} trial(s) (${subject.mode})`);
  const inputs = new Map(cases.map(({ id, input }) => [id, input]));
  try {
    for (const trial of remainingTrials(report)) {
      const input = inputs.get(trial.id);
      if (!input) {
        throw new Error(`Missing material for ${trial.id}.`);
      }
      const observation = await runTrial(subject, input, reviewer);
      report.results.push({ ...trial, ...observation });
      await checkpoint.save(report);
      const verdict =
        observation.status === "accepted"
          ? "accepted"
          : `${observation.status} (${observation.error})`;
      console.log(`${trial.id}/${trial.trial}: ${verdict}`);
    }
    await checkpoint.save({ ...report, complete: true });
  } finally {
    await checkpoint.close();
  }
  if (report.results.some(({ status }) => status !== "accepted")) {
    process.exitCode = 1;
  }
};

const run = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      case: { type: "string", multiple: true },
      partition: { type: "string" },
      trials: { type: "string" },
      list: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const [provider, model] = positionals;
  const live = liveSubject.safeParse({ mode: "live", provider, model });
  if (positionals.length !== 0 && (positionals.length !== 2 || !live.success)) {
    throw new Error(usage);
  }
  const selected =
    values.list && !values.case && values.partition === undefined
      ? reviewCases
      : selectCases(values);
  if (values.list) {
    for (const { id, partition } of selected) {
      console.log(`${id}\t${partition}`);
    }
    return;
  }
  const trials = trialCount.safeParse(Number(values.trials ?? 1));
  if (!trials.success) {
    throw new Error(`--trials requires an integer from 1 to ${MAX_TRIALS}.`);
  }
  await executeRun(live.success ? live.data : { mode: "scripted" }, selected, trials.data);
};

try {
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not run AI review evals.");
  process.exitCode = 1;
}
