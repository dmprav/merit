import { z } from "zod";

import { savedEvidenceSchema } from "@merit/assistant/conversation";
import { reportHeader, sameTrialPlan, trialIdentity, validateCohort } from "@merit/evals/report";
import {
  aiProviderIds,
  providerAttemptOutcomes,
} from "@merit/organizations/domain/provider-attempt";

export const liveSubject = z.object({
  mode: z.literal("live"),
  provider: z.enum(aiProviderIds),
  model: z.string().regex(/^[a-zA-Z0-9._:-]{1,200}$/),
});

export const attemptSchema = z.object({
  outcome: z.enum(providerAttemptOutcomes).nullable(),
  elapsedMs: z.int().nonnegative().nullable(),
  httpStatus: z.int().nullable(),
  inputTokens: z.int().nonnegative().nullable(),
  outputTokens: z.int().nonnegative().nullable(),
  returnedModel: z.string().nullable(),
});

const trialObservation = z.object({
  status: z.enum(["finished", "provider_error", "runtime_error"]),
  grade: z.enum(["passed", "failed"]).nullable(),
  checks: z.array(z.object({ name: z.string(), passed: z.boolean() })),
  attempts: z.array(attemptSchema),
  conversationStatus: z.string().optional(),
  answer: z.string().optional(),
  citations: z.array(savedEvidenceSchema.shape.citation).optional(),
  error: z.string().optional(),
});

export type TrialObservation = z.infer<typeof trialObservation>;

const reportSchema = reportHeader.extend({
  version: z.literal(1),
  subject: z.discriminatedUnion("mode", [z.object({ mode: z.literal("scripted") }), liveSubject]),
  results: z.array(trialIdentity.and(trialObservation)),
});

export type AssistantReport = z.infer<typeof reportSchema>;

export const parseReport = (data: unknown, label: string) => {
  const report = reportSchema.parse(data);
  validateCohort(report, label);
  return report;
};

export const assertComparable = (base: AssistantReport, candidate: AssistantReport) => {
  if (!base.complete || !candidate.complete || !sameTrialPlan(base, candidate)) {
    throw new Error("Compare complete reports with the same cases and trial count.");
  }
  if (base.casesHash !== candidate.casesHash || base.subject.mode !== candidate.subject.mode) {
    throw new Error("Compare reports with the same cases, grader, and run mode.");
  }
};
