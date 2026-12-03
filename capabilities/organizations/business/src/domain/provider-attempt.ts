export const providerAttemptFeatures = ["assistant", "ai_review"] as const;

export const providerAttemptOutcomes = [
  "succeeded",
  "http_error",
  "network_error",
  "timeout",
  "cancelled",
  "invalid_response",
  "invalid_output",
  "criteria_mismatch",
  "unverifiable_citation",
  "amount_exceeds_request",
  "not_sent",
] as const;

export type ProviderAttemptIdentity = {
  organizationId: string;
  /** Fresh, private worker receipt shared only with the settlement operation. */
  attemptId: string;
  provider?: "openai" | "anthropic";
  requestedModel: string;
} & (
  | { feature: "assistant"; conversationId: string; turnNumber: number; runId?: never }
  | { feature: "ai_review"; runId: string; conversationId?: never; turnNumber?: never }
);

export type ProviderAttemptResult = {
  outcome: (typeof providerAttemptOutcomes)[number];
  elapsedMs: number;
  httpStatus?: number;
  requestId?: string;
  retryAfterMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  /** A known global route settles at the standard rate. Missing geography keeps the regional premium. */
  inferenceGeo?: "global" | "us";
  returnedModel?: string;
};

export type ProviderAttempt = {
  provider?: "OpenAI" | "Anthropic";
  reserve(bounds: ProviderRequestBounds): Promise<void>;
  /** Resolves when fetch starts or the attempt ends without dispatch. */
  dispatched?: Promise<void>;
  start(): void;
  record(metadata: Partial<Omit<ProviderAttemptResult, "outcome">>): void;
  finish(outcome: ProviderAttemptResult["outcome"]): Promise<void>;
};

export type ProviderRequestBounds = { inputBytes: number; maxOutputTokens: number };

export class ProviderSpendLimitError extends Error {
  readonly retryAt?: string;

  constructor(retryAt?: string) {
    super(
      retryAt
        ? "Merit AI has reached its spending limit."
        : "This request exceeds the Merit AI spending limit. Try a smaller request.",
    );
    this.retryAt = retryAt;
  }
}
