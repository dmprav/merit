import type { AiReviewRun, AiReviewOperationResult } from "@merit/reviews/api";
import type { AiReviewPageAvailability, AiReviewEntry } from "@merit/reviews/domain";

export type AiReviewProvider = { provider: string; model: string };

export type AiReviewRunResponse =
  | AiReviewOperationResult
  | { status: "unavailable" | "signed_out" };

export type AiReviewTransport = (runId: string) => Promise<AiReviewRunResponse>;

export type AiReviewData = {
  reviews: readonly AiReviewEntry[];
  activeRuns: readonly AiReviewRun[];
  latestReviewOutcome: {
    runId: string;
    state: "failed" | "unconfirmed" | "cancelled";
    retryAt?: string;
  } | null;
  availability: AiReviewPageAvailability;
  provider: AiReviewProvider | null;
  requestConsent?: (start: () => Promise<void>) => void;
  run: AiReviewTransport;
  read: AiReviewTransport;
  cancel: AiReviewTransport;
  refresh: () => Promise<void>;
};
