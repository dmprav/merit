import type { GrantmakingQueries } from "@merit/grantmaking/api";

export type GrantmakingOperations = Pick<
  GrantmakingQueries,
  | "readRoundClosure"
  | "endRound"
  | "confirmDecisionConditions"
  | "listContactApplications"
  | "listRoundSummaries"
  | "readRound"
  | "listApplications"
  | "readApplication"
  | "listReviews"
  | "roundContent"
  | "applicationContent"
  | "roundHistory"
  | "applicationHistory"
  | "listWorkspaceActivity"
  | "searchWorkspace"
>;

export type ApplicationRecordOperations = Pick<
  GrantmakingQueries,
  "readWorkingRevision" | "readReviewRequest" | "readAssessmentVersion" | "readWithdrawalReviews"
>;
