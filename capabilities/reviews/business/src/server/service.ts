import type { Database } from "@merit/db";
import type { Actor } from "@merit/identity";
import type { WorkspaceChangeObserver } from "@merit/organizations/domain";

import type { AiReviewRunWork } from "../api/commands/ai-reviews";
import {
  applicationReviewersPageInput,
  reviewerAssignmentsPageInput,
  reviewerAddressSchema,
  reviewerListInput,
  reviewerApplicationSchema,
  type ReviewerDelivery,
  type ReviewerResult,
  type ManagerAssignmentService,
  type ReviewerParticipationService,
  type ReviewerSummary,
  type ReviewerWriteResult,
} from "../api/reviewer";
import type { ReviewService } from "../api/service";
import { acceptAiReviewRun, cancelAiReviewRun } from "./commands/ai-review-runs";
import {
  inviteReviewer,
  manageReviewer,
  respondToReview,
  saveReviewerDraft,
  submitReviewerAssessment,
} from "./commands/reviewer";
import {
  requestReviewerDelivery,
  type ReviewerDeliveryDependencies,
} from "./commands/reviewer-delivery";
import { saveApplicationReview } from "./commands/reviews";
import { getAiReviewRun } from "./queries/ai-review-runs";
import { readApplicationAiReviews } from "./queries/ai-reviews";
import {
  listReviewerAssignments,
  readAssignmentAuthority,
  listAssignmentPage,
  readReviewerAssignment,
  managerReviewerAssignments,
  managerReviewerHistory,
} from "./queries/reviewer";

type Dependencies = { database: <T>(operation: (db: Database) => Promise<T>) => Promise<T> };

type ReviewerDependencies = ReviewerDeliveryDependencies & {
  onSubmitted?: WorkspaceChangeObserver;
};

const reviewerReads = ({
  database,
}: Dependencies): Pick<ReviewerParticipationService, "read" | "list" | "listPage"> &
  Pick<ManagerAssignmentService, "forApplication" | "forApplicationPage"> => ({
  listPage: async (actor, input) => {
    const parsed = reviewerAssignmentsPageInput.safeParse(input);
    return parsed.success
      ? database((db) => listAssignmentPage(db, actor, parsed.data))
      : { status: "invalid", error: "invalid_input" };
  },
  forApplication: async (actor, input) => {
    const parsed = reviewerApplicationSchema.safeParse(input);
    return parsed.success
      ? database((db) => managerReviewerAssignments(db, actor, parsed.data))
      : { status: "invalid", error: "invalid_input" };
  },
  forApplicationPage: async (actor, input) => {
    const parsed = applicationReviewersPageInput.safeParse(input);
    return parsed.success
      ? database((db) => listAssignmentPage(db, actor, parsed.data))
      : { status: "invalid", error: "invalid_input" };
  },

  read: async (actor, input) => {
    const parsed = reviewerAddressSchema.safeParse(input);
    if (!parsed.success) {
      return { status: "invalid", error: "invalid_input" };
    }
    return database((db) =>
      readReviewerAssignment(db, actor, parsed.data.assignmentId, parsed.data.workspaceSlug),
    );
  },
  list: async (actor, input) => {
    const parsed = reviewerListInput.safeParse(input);
    if (!parsed.success) {
      return { status: "invalid", error: "invalid_input" };
    }
    return database((db) => listReviewerAssignments(db, actor, parsed.data?.workspaceSlug));
  },
});

const withDelivery = <T>(
  result: ReviewerResult<T>,
  reviewerDelivery: ReviewerDelivery | undefined,
): ReviewerWriteResult<T> =>
  result.status === "ok" && reviewerDelivery ? { ...result, reviewerDelivery } : result;

export const createReviewerService = (
  dependencies: ReviewerDependencies,
): ManagerAssignmentService & ReviewerParticipationService => {
  const { database } = dependencies;
  const reads = reviewerReads(dependencies);

  const managerAssignment = async (
    actor: Actor,
    { workspaceSlug, publicId }: { workspaceSlug: string; publicId: string },
    id: string,
  ): Promise<ReviewerResult<ReviewerSummary>> => {
    const rows = await reads.forApplication(actor, { workspaceSlug, publicId });
    const value = rows.status === "ok" ? rows.value.find((row) => row.id === id) : undefined;
    return value ? ({ status: "ok", value } as const) : ({ status: "not_found" } as const);
  };

  return {
    history: (actor, input) => database((db) => managerReviewerHistory(db, actor, input)),
    assignmentAuthority: (actor, slug, ids) =>
      database((db) => readAssignmentAuthority(db, actor, slug, ids)),
    ...reads,
    invite: async (actor, input) => {
      const result = await database((db) => inviteReviewer(db, actor, input));
      if (result.status !== "ok") {
        return result;
      }
      const delivery = await requestReviewerDelivery(
        dependencies,
        actor.userId,
        result.id,
        "invitation",
        { workspaceSlug: input.workspaceSlug },
      );
      return withDelivery(await managerAssignment(actor, input, result.id), delivery);
    },
    manage: async (actor, input) => {
      const result = await database((db) => manageReviewer(db, actor, input));
      if (result.status !== "ok") {
        return result;
      }
      const delivery =
        input.action === "resend" || input.action === "retry_notification"
          ? await requestReviewerDelivery(
              dependencies,
              actor.userId,
              result.id,
              input.action === "resend" ? "invitation" : "submission",
              { workspaceSlug: input.workspaceSlug },
            )
          : undefined;
      return withDelivery(await managerAssignment(actor, input, result.id), delivery);
    },
    respond: async (actor, input) => {
      const result = await database((db) => respondToReview(db, actor, input));
      if (result.status !== "ok") {
        return result;
      }
      const page = await reads.read(actor, {
        assignmentId: result.id,
        workspaceSlug: input.workspaceSlug,
      });
      return page.status === "ok" ? { status: "ok", value: page.value.assignment } : page;
    },
    saveDraft: (actor, input) => database((db) => saveReviewerDraft(db, actor, input)),
    submit: async (actor, input) => {
      const result = await database((db) =>
        submitReviewerAssessment(db, actor, input, dependencies.onSubmitted),
      );
      if (result.status !== "ok") {
        return result;
      }
      const delivery = await requestReviewerDelivery(
        dependencies,
        actor.userId,
        input.assignmentId,
        "submission",
        { workspaceSlug: input.workspaceSlug, submissionCommandId: input.commandId },
      );
      return withDelivery(result, delivery);
    },
  };
};

export const createReviewService = ({
  database,
  reviewer,
  startReviewWork,
  stopReviewWork,
}: Dependencies & {
  startReviewWork?: (work: AiReviewRunWork) => Promise<unknown>;
  stopReviewWork?: (work: AiReviewRunWork) => Promise<unknown>;
  reviewer?: NonNullable<ReviewService["aiReviewProvider"]>;
}): ReviewService => ({
  saveReview: (actor, input) => database((db) => saveApplicationReview(db, actor, input)),
  startAiReviewRun: (actor, input) =>
    acceptAiReviewRun(database, actor, input, reviewer, startReviewWork),
  getAiReviewRun: (actor, input) => getAiReviewRun(database, actor, input),
  cancelAiReviewRun: (actor, input) => cancelAiReviewRun(database, actor, input, stopReviewWork),
  readAiReviews: (actor, input) => database((db) => readApplicationAiReviews(db, actor, input)),
  aiReviewProvider: reviewer ? { provider: reviewer.provider, model: reviewer.model } : null,
});
