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
> & {
  /** The absolute URL of a round or application record. */
  recordUrl: (workspaceSlug: string, kind: "application" | "round", id: string) => string;
};
