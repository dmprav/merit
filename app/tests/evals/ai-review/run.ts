import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { openCheckpoint } from "@merit/evals/checkpoint";
import { fingerprint, worktreeIdentity } from "@merit/evals/fingerprint";
import {
  finishCheckpoint,
  recoveryIdentity,
  resumeCheckpoint,
  resumePath,
} from "@merit/evals/recovery";
import { MAX_TRIALS, trialCount } from "@merit/evals/report";
import {
  aiReviewInput,
  aiReviewInstructions,
  aiReviewOutputJsonSchema,
} from "@merit/reviews/domain";

import { reviewCases, selectCases } from "./cases";
import { liveSubject, parseReport, stoppedStatus, type ReviewReport } from "./review-report";
import { reviewSubjectSources } from "./subject-sources";
import { calibrateVerifier, liveReviewer, runTrial, scriptedReviewer } from "./trial";

const usage = `Usage: vp run eval ai-review [anthropic|openai MODEL] [--case ID] [--partition core|adversarial|held-out] [--trials N] [--list]
       vp run eval ai-review --resume REPORT.json`;
const repository = fileURLToPath(new URL("../../../../", import.meta.url));

const sourceContents = (paths: string[]) =>
  paths.map((path) => [path, readFileSync(join(repository, path), "utf8")]);

const caseInputs = (selected: ReturnType<typeof selectCases>) =>
  selected.map(({ material, criteria, ...item }) => ({
    ...item,
    input: aiReviewInput(material, criteria),
  }));

const reportPlan = (
  subject: ReviewReport["subject"],
  selected: ReturnType<typeof selectCases>,
  trials: number,
) => {
  const cases = caseInputs(selected);
  const plan = { selected: cases.map(({ id }) => id), trials };
  const { head, sourceHash } = worktreeIdentity(repository);
  return {
    head,
    casesHash: fingerprint({
      cases,
      sources: sourceContents([
        "app/tests/evals/ai-review/trial.ts",
        "capabilities/reviews/business/src/domain/ai-review/ai-review.ts",
        "capabilities/reviews/business/src/domain/reviews.ts",
        "foundation/money/src/index.ts",
      ]),
    }),
    subjectHash: fingerprint({
      subject,
      instructions: aiReviewInstructions,
      schema: aiReviewOutputJsonSchema,
      sources: sourceContents(reviewSubjectSources(repository)),
    }),
    subject,
    ...plan,
    cases,
    recovery: recoveryIdentity("ai-review", sourceHash, plan),
  };
};

const executeRun = async (
  path: string,
  checkpoint: Awaited<ReturnType<typeof openCheckpoint<ReviewReport>>>,
) => {
  const { report } = checkpoint;
  const { cases, trials, subject } = report;
  console.log(`Report: ${path}`);
  console.log(`Running ${cases.length} AI review cases × ${trials} trial(s) (${subject.mode})`);
  const complete = await finishCheckpoint(
    checkpoint,
    path,
    () => {
      const reviewer = subject.mode === "live" ? liveReviewer(subject) : scriptedReviewer();
      const currentCases = caseInputs(selectCases({ case: report.selected }));
      const inputs = new Map(currentCases.map(({ id, input }) => [id, input]));
      return async (trial) => {
        const input = inputs.get(trial.id);
        if (!input) {
          throw new Error(`Missing material for ${trial.id}.`);
        }
        const observation = await runTrial(subject, input, reviewer);
        const verdict =
          observation.status === "accepted"
            ? "accepted"
            : `${observation.status} (${observation.error})`;
        console.log(`${trial.id}/${trial.trial}: ${verdict}`);
        return { ...trial, ...observation };
      };
    },
    stoppedStatus,
  );
  if (!complete || report.results.some(({ status }) => status !== "accepted")) {
    process.exitCode = 1;
  }
};

const resumeRun = async (path: string) => {
  const checkpoint = await resumeCheckpoint(
    path,
    parseReport,
    ({ subject, selected, trials, cases }) => {
      const plan = reportPlan(subject, selectCases({ case: selected }), trials);
      if (!isDeepStrictEqual(cases, JSON.parse(JSON.stringify(plan.cases)))) {
        throw new Error(`Case details do not match the current eval cases: ${path}`);
      }
      return plan;
    },
  );
  await executeRun(path, checkpoint);
};

const startRun = async (
  subject: ReviewReport["subject"],
  selected: ReturnType<typeof selectCases>,
  trials: number,
) => {
  const plan = reportPlan(subject, selected, trials);
  const [first] = plan.cases;
  if (!first) {
    throw new Error("An AI review eval requires at least one case.");
  }
  const report: ReviewReport = {
    ...plan,
    version: 1,
    startedAt: new Date().toISOString(),
    complete: false,
    calibration: await calibrateVerifier(first.input),
    results: [],
  };
  const root = join(repository, ".tmp", "evals", "ai-review");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(mkdtempSync(join(root, `${subject.mode}-`)), "report.json");
  await executeRun(path, await openCheckpoint(path, { initial: report }));
};

const run = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      case: { type: "string", multiple: true },
      partition: { type: "string" },
      trials: { type: "string" },
      resume: { type: "string" },
      list: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.resume !== undefined) {
    return resumeRun(resumePath(repository, values.resume, positionals, values));
  }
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
  await startRun(live.success ? live.data : { mode: "scripted" }, selected, trials.data);
};

try {
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not run AI review evals.");
  process.exitCode = 1;
}
