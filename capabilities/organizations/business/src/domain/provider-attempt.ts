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
  returnedModel?: string;
};

export type ProviderAttempt = {
  start(): void;
  record(metadata: Partial<Omit<ProviderAttemptResult, "outcome">>): void;
  finish(outcome: ProviderAttemptResult["outcome"]): Promise<void>;
};
