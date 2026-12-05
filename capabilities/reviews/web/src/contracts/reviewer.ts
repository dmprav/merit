import type { PageSource } from "@merit/query/contracts";
import type {
  ManagerAssignmentService,
  ReviewerParticipationService,
  ReviewerResult,
  ReviewerPage,
  ReviewerSummary,
  ReviewerEvent,
} from "@merit/reviews/api";

export type ReviewerResponse<T> = ReviewerResult<T> | { status: "unavailable" | "signed_out" };

export type ReviewerData = {
  read: () => Promise<ReviewerResponse<ReviewerPage>>;
  respond: (
    input: Parameters<ReviewerParticipationService["respond"]>[1],
  ) => Promise<ReviewerResponse<ReviewerSummary>>;
  save: (
    input: Parameters<ReviewerParticipationService["saveDraft"]>[1],
  ) => Promise<ReviewerResponse<{ revision: number }>>;
  submit: (
    input: Parameters<ReviewerParticipationService["submit"]>[1],
  ) => Promise<ReviewerResponse<{ revision: number }>>;
};

export type ManagerReviewerData = {
  historySource?: (assignment: ReviewerSummary) => PageSource<ReviewerEvent>;
  read: () => Promise<ReviewerResponse<(ReviewerSummary & { history?: ReviewerEvent[] })[]>>;
  invite: (
    requestId: string,
    dueDate: string | null,
    commandId: string,
  ) => Promise<ReviewerResponse<ReviewerSummary>>;
  manage: (
    assignment: ReviewerSummary,
    action: Parameters<ManagerAssignmentService["manage"]>[1]["action"],
    note: string,
    commandId: string,
  ) => Promise<ReviewerResponse<ReviewerSummary>>;
  refresh: () => Promise<void>;
};
