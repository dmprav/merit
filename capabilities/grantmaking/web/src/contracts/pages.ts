import type { IntakeData } from "@merit/applications-web/contracts";
import type { DecisionData } from "@merit/decisions-web/contracts";
import type { RoundClosureSummary, RoundSummary } from "@merit/grantmaking/api";
import type {
  ApplicationView as Application,
  ApplicationRoundContext,
  RoundPage,
} from "@merit/grantmaking/api";
import type { RecommendationData } from "@merit/recommendations-web/contracts";
import type { ReviewData } from "@merit/reviews-web/contracts";
import type { AiReviewData } from "@merit/reviews-web/contracts/ai-review";
import type { PreparationData } from "@merit/rounds-web/contracts";

import type { ApplicationList } from "./application-list";
import type { CreationData } from "./creation";

export type ApplicationData = {
  round: ApplicationRoundContext;
  application: Application;
  key: string;
  recommendation: RecommendationData;
  decision: DecisionData;
  reviews: ReviewData | null;
  aiReview: AiReviewData | null;
  intake: IntakeData | null;
};

export type RoundClosureData = {
  read: () => Promise<
    | { status: "ok"; summary: RoundClosureSummary }
    | { status: "not_found" | "unavailable" | "signed_out" }
  >;
  end: (expectedToken: string) => Promise<{
    status: "ok" | "ended" | "unresolved" | "conflict" | "not_found" | "unavailable" | "signed_out";
  }>;
  confirmConditions: (
    applicationId: string,
    expectedRevision: number,
  ) => Promise<{
    status: "ok" | "conflict" | "invalid" | "not_found" | "unavailable" | "signed_out";
  }>;
  refresh: () => Promise<void>;
};

/** An ended round's closing summary as read: `retry` reads it again after a failure. */
export type EndedRoundClosure =
  | { state: "loading" }
  | { state: "failed"; retry: () => void }
  | { state: "ok"; summary: RoundClosureSummary };

export type RoundData = {
  closure?: RoundClosureData;
  /** Present once the round has ended. */
  endedClosure?: EndedRoundClosure;
  applicationList: ApplicationList;
  round: RoundPage;
  preparation: PreparationData | null;
  createApplication: CreationData | null;
};

export type RoundsData = {
  rounds: readonly RoundSummary[];
  createRound: CreationData | null;
};

export type ActivityFilters = { roundId: string; personId: string };
