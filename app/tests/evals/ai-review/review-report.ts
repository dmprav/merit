import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { recoverySchema, terminalProviderStatus, validateRecovery } from "@merit/evals/recovery";
import { reportHeader, sameTrialPlan, trialIdentity, validateCohort } from "@merit/evals/report";
import { providerAttemptOutcomes } from "@merit/organizations/domain/provider-attempt";

const modelId = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9._:-]{1,200}$/);
export const liveSubject = z.object({
  mode: z.literal("live"),
  provider: z.enum(["anthropic", "openai"]),
  model: modelId,
});
const subject = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("scripted") }),
  liveSubject,
]);

export type LiveSubject = z.infer<typeof liveSubject>;

const contractError = z.enum([
  "invalid_output",
  "criteria_mismatch",
  "unverifiable_citation",
  "amount_exceeds_request",
]);
export const providerError = z
  .enum(providerAttemptOutcomes)
  .exclude([...contractError.options, "succeeded"]);

const count = z.int().nonnegative();
const jsonObject = z.record(z.string(), z.json());
const measurement = z.object({
  elapsedMs: count,
  inputTokens: count.optional(),
  cachedInputTokens: count.optional(),
  outputTokens: count.optional(),
  returnedModel: modelId.optional(),
  httpStatus: z.int().min(100).max(599).optional(),
  inferenceGeo: z.enum(["global", "us"]).optional(),
  costMicros: count.nullable(),
});

const trialObservation = z
  .discriminatedUnion("status", [
    z.object({ status: z.literal("accepted"), output: jsonObject }),
    z.object({ status: z.literal("rejected"), error: contractError }),
    z.object({ status: z.literal("provider_error"), error: providerError }),
  ])
  .and(z.object({ measurement }));

export type TrialObservation = z.infer<typeof trialObservation>;

export const stoppedStatus = (result: TrialObservation) =>
  result.status === "provider_error" && result.error === "http_error"
    ? terminalProviderStatus(result.measurement.httpStatus)
    : undefined;

const trialResult = trialIdentity.and(trialObservation);

const reportSchema = reportHeader.extend({
  version: z.literal(1),
  subject,
  calibration: z.literal("unverifiable_citation"),
  cases: z.array(
    z.object({
      id: z.string().min(1),
      partition: z.enum(["core", "adversarial", "held-out"]),
      rubric: z.array(z.string().min(1)).nonempty(),
      input: z
        .object({ application: jsonObject, criteria: z.array(jsonObject) })
        .catchall(z.json()),
    }),
  ),
  results: z.array(trialResult),
  recovery: recoverySchema("ai-review", trialResult).optional(),
});

export type ReviewReport = z.infer<typeof reportSchema>;

export const parseReport = (data: unknown, file: string): ReviewReport => {
  const report = reportSchema.parse(data);
  validateCohort(report, file);
  validateRecovery(report, report.recovery?.stopped, file, stoppedStatus);
  if (
    report.cases.length !== report.selected.length ||
    report.cases.some(({ id }, index) => id !== report.selected[index])
  ) {
    throw new Error(`Case details do not match the report selection: ${file}`);
  }
  return report;
};

export const readReport = (file: string) =>
  parseReport(JSON.parse(readFileSync(file, "utf8")), file);

export const assertComparableReports = (base: ReviewReport, candidate: ReviewReport) => {
  if (!base.complete || !candidate.complete || !sameTrialPlan(base, candidate)) {
    throw new Error("Compare complete reports with the same cases and trial count.");
  }
  if (base.casesHash !== candidate.casesHash || base.subject.mode !== candidate.subject.mode) {
    throw new Error("Compare reports with the same case and grader fingerprint and run mode.");
  }
  if (!isDeepStrictEqual(base.cases, candidate.cases)) {
    throw new Error("Compare reports with identical case details.");
  }
};
