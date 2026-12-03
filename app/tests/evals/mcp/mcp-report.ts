import { readFileSync } from "node:fs";

import { z } from "zod";

import { reportHeader, sameTrialPlan, trialIdentity, validateCohort } from "@merit/evals/report";

import { invitationCalibration, trialResult } from "./result.ts";

export const evalSubject = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("scripted"), auth: z.null(), model: z.null() }),
  z.object({
    mode: z.enum(["codex", "claude"]),
    auth: z.enum(["subscription", "api-key"]),
    model: z.string().trim().min(1),
  }),
]);

export type EvalSubject = z.infer<typeof evalSubject>;

const currentHeader = reportHeader.extend({
  version: z.literal(6),
  sourceHash: z.hash("sha256"),
  results: z.array(trialResult.extend(trialIdentity.shape)),
  calibration: invitationCalibration.optional(),
});

const currentReport = currentHeader.and(evalSubject);

export type CurrentReport = z.infer<typeof currentReport>;

const legacyReport = currentHeader
  .omit({ trials: true, casesHash: true, subjectHash: true, sourceHash: true })
  .extend({
    version: z.union([z.literal(4), z.literal(5)]),
    suite: z.string().min(1),
    results: z.array(trialResult),
  })
  .and(evalSubject);

const reportSchema = z.union([currentReport, legacyReport]);

export const needsCalibration = ({ mode, selected }: Pick<CurrentReport, "mode" | "selected">) =>
  mode === "scripted" && selected.includes("compose-invite");

export const parseReport = (data: unknown, file: string) => {
  const parsed = reportSchema.parse(data);
  const run =
    parsed.version === 6
      ? parsed
      : { ...parsed, trials: 1, results: parsed.results.map((item) => ({ ...item, trial: 1 })) };
  validateCohort(run, file);
  if (run.complete && needsCalibration(run) && !run.calibration) {
    throw new Error(
      `Complete scripted report is missing successful invitation calibration: ${file}`,
    );
  }
  if (
    run.version === 6 &&
    !run.complete &&
    run.results.length === run.selected.length * run.trials &&
    (!needsCalibration(run) || run.calibration)
  ) {
    throw new Error(`Report has all required grades but is marked incomplete: ${file}`);
  }
  return run;
};

export type McpReport = ReturnType<typeof parseReport>;

export const readReport = (file: string) =>
  parseReport(JSON.parse(readFileSync(file, "utf8")), file);

export const resumeReport = (data: unknown, file: string, expected: CurrentReport) => {
  const run = parseReport(data, file);
  if (run.version !== 6) {
    throw new Error(`This report version cannot be resumed: ${file}`);
  }
  if (run.complete) {
    throw new Error(`This report is already complete: ${file}`);
  }
  if (
    run.casesHash !== expected.casesHash ||
    run.subjectHash !== expected.subjectHash ||
    run.sourceHash !== expected.sourceHash ||
    run.head !== expected.head ||
    run.mode !== expected.mode ||
    run.model !== expected.model ||
    run.auth !== expected.auth ||
    !sameTrialPlan(run, expected)
  ) {
    throw new Error(
      `Resume requires the original worktree, cases, trial count and runner: ${file}`,
    );
  }
  return run;
};

export const assertComparableReports = (base: McpReport, candidate: McpReport) => {
  if (!base.complete || !candidate.complete || !sameTrialPlan(base, candidate)) {
    throw new Error("Compare complete reports with the same cases and trial count.");
  }
  if (base.version === 6 && candidate.version === 6) {
    const sameMode = (base.mode === "scripted") === (candidate.mode === "scripted");
    if (base.casesHash !== candidate.casesHash || !sameMode) {
      throw new Error(
        "Compare reports with the same case and grading basis, and both scripted or both live.",
      );
    }
    return;
  }
  if (
    base.version === 6 ||
    candidate.version === 6 ||
    base.suite !== candidate.suite ||
    base.mode !== candidate.mode ||
    base.auth !== candidate.auth ||
    base.model !== candidate.model
  ) {
    throw new Error("Compare legacy reports with the same suite, runner, auth mode and model.");
  }
};
