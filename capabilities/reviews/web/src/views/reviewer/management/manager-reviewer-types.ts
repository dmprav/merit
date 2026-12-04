import { type ReviewState } from "@merit/reviews/domain";

import type { useManagerReviewers } from "../../../controllers/reviewer/use-manager-reviewers";

export type ManagerWork = NonNullable<ReturnType<typeof useManagerReviewers>>;

export type ManagerError =
  | "limited"
  | "inviteInvalid"
  | "reviewerMembershipRequired"
  | "contactUnavailable"
  | "contactEmailRequired"
  | "managerEmailRequired"
  | "stale"
  | "applicationWithdrawn"
  | "roundEnded"
  | "unavailable"
  | null;

export type ReviewRequest = ReviewState["requests"][number];
