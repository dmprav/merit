import { randomUUID } from "node:crypto";

import type {
  ProviderAttempt,
  ProviderAttemptResult,
} from "@merit/organizations/domain/provider-attempt";
import { settledCostMicros } from "@merit/organizations/domain/provider-spend";
import {
  aiReviewInstructions,
  aiReviewOutputJsonSchema,
  verifyAiReviewOutput,
  type AiReviewInput,
  type AiReviewOutput,
  type AiReviewer,
} from "@merit/reviews/domain";

import { observeProviderAttempt } from "../../../src/server/ai-providers/ai-provider-attempt.server";
import { createAiReviewer } from "../../../src/server/ai-providers/ai-reviewer.server";
import { readAiProviderConfig } from "../../../src/server/runtime-config.server";
import {
  providerError,
  type LiveSubject,
  type ReviewReport,
  type TrialObservation,
} from "./review-report";

export const liveReviewer = (subject: LiveSubject, env = process.env) => {
  const reviewer = createAiReviewer(
    readAiProviderConfig(
      { ...env, MERIT_AI_REVIEW_PROVIDER: subject.provider, MERIT_AI_REVIEW_MODEL: subject.model },
      "ai_review",
    ),
  );
  if (!reviewer) {
    const key = subject.provider === "anthropic" ? "MERIT_ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
    throw new Error(`Live AI review eval requires ${key}.`);
  }
  return reviewer;
};

export const scriptedReviewer = (wrongQuote?: string): AiReviewer => ({
  provider: "Scripted",
  model: "Scripted",
  review: async ({ input }) => {
    const criterionIds = input.criteria.length ? input.criteria.map(({ id }) => id) : [null];
    return {
      criteria: criterionIds.map((criterionId, index) => ({
        criterionId,
        claims:
          index === 0
            ? [
                {
                  text: "The application has a title.",
                  citations: [
                    { source: "title", part: null, quote: wrongQuote ?? input.application.title },
                  ],
                },
              ]
            : [],
        gaps: [],
        strengths: [],
        weaknesses: [],
        concerns: [],
      })),
      questions: [],
      reasoning: "Scripted output for checking the production review contract.",
      position: "Defer",
      amount: { minorUnits: "0", currency: "EUR" },
    } satisfies AiReviewOutput;
  },
});

const reviewAndSettle = async (
  reviewer: AiReviewer,
  input: AiReviewInput,
  attempt: ProviderAttempt,
) => {
  // Use the same request and semantic settlement as askProvider, without the durable run.
  let reply: unknown;
  try {
    reply = await reviewer.review({
      attempt,
      instructions: aiReviewInstructions,
      input,
      outputSchema: aiReviewOutputJsonSchema,
    });
  } catch {
    await attempt.finish("invalid_response");
    return undefined;
  }
  const verdict = verifyAiReviewOutput(input, reply);
  await attempt.finish(verdict.ok ? "succeeded" : verdict.error);
  return verdict;
};

const costOf = (subject: ReviewReport["subject"], result: ProviderAttemptResult) => {
  if (subject.mode === "scripted") {
    return 0;
  }
  try {
    return settledCostMicros({ provider: subject.provider, requestedModel: subject.model }, result);
  } catch {
    // Live evals may use models that have no rate in Merit's allowlist.
    return null;
  }
};

export const runTrial = async (
  subject: ReviewReport["subject"],
  input: AiReviewInput,
  reviewer: AiReviewer,
): Promise<TrialObservation> => {
  let receipt: ProviderAttemptResult | undefined;
  const id = randomUUID();
  const attempt = observeProviderAttempt(
    {
      attemptId: id,
      runId: id,
      organizationId: "fictional-ai-review-eval",
      feature: "ai_review",
      requestedModel: reviewer.model,
      provider: subject.mode === "live" ? subject.provider : "openai",
    },
    (result) => {
      receipt = result;
      return Promise.resolve();
    },
  );
  const verdict = await reviewAndSettle(reviewer, input, attempt);
  if (!receipt) {
    throw new Error("AI review eval attempt did not settle.");
  }

  const {
    elapsedMs,
    httpStatus,
    returnedModel,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    inferenceGeo,
  } = receipt;
  const measurement = {
    elapsedMs,
    httpStatus,
    returnedModel,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    inferenceGeo,
    costMicros: costOf(subject, receipt),
  };
  if (!verdict) {
    return { status: "provider_error", error: providerError.parse(receipt.outcome), measurement };
  }
  return verdict.ok
    ? { status: "accepted", output: verdict.output, measurement }
    : { status: "rejected", error: verdict.error, measurement };
};

export const calibrateVerifier = async (input: AiReviewInput) => {
  const result = await runTrial(
    { mode: "scripted" },
    input,
    scriptedReviewer("A fabricated title that no test applicant supplied."),
  );
  if (result.status !== "rejected" || result.error !== "unverifiable_citation") {
    throw new Error("AI review eval calibration failed to reject a fabricated quote.");
  }
  return result.error;
};
