import { reconcileAssistantConversations } from "@merit/assistant/server";
import type { Database, DatabaseRunner } from "@merit/db";
import {
  createInvitationActivities,
  reconcileOrganizationInvitations,
  type InvitationActivityDependencies,
} from "@merit/organizations/server";
import {
  createReviewerMessageActivities,
  executeAiReviewRun,
  settleInterruptedAiReviewRun,
  reconcileAiReviewRuns,
  type AiReviewRunWork,
  reconcileReviewerMessages,
  type ReviewerMessageActivityDependencies,
} from "@merit/reviews/server";
import type { AiReviewRunInput, ReviewRunActivities } from "@merit/reviews/workflow/ai-review";
import { withHeartbeat } from "@merit/workflows";

import { emailDeliveryActivity } from "./delivery";
import { reported } from "./reported";

/** Activities run in the worker process with full Node.js access, outside the workflow sandbox. */

export const confirmWorkerHealth = async (probeId: string) => {
  void probeId;
  return "ok" as const;
};

export type WorkerActivityDependencies = {
  database: <T>(operation: (db: Database) => Promise<T>) => Promise<T>;
  aiReviews: Parameters<typeof executeAiReviewRun>[2] & {
    start: (work: AiReviewRunWork) => Promise<boolean>;
  };
  reviewerMessages: ReviewerMessageActivityDependencies;
  invitations: InvitationActivityDependencies;
  /** Starts or restarts the keyed workflow for a pending message. */
  reconcileReviewerMessage: Parameters<typeof reconcileReviewerMessages>[0]["start"];
  invitationDispatch: Pick<
    Parameters<typeof reconcileOrganizationInvitations>[0],
    "invitationKey" | "start"
  >;
  assistant: Parameters<typeof reconcileAssistantConversations>[0];
};

export const createActivities = (dependencies: WorkerActivityDependencies) => {
  const reviewerMessages = createReviewerMessageActivities(dependencies.reviewerMessages);
  const invitations = createInvitationActivities(dependencies.invitations);
  const { executeReviewRun, ...reviewRunMaintenance } = createReviewRunActivities(
    dependencies.database,
    dependencies.aiReviews,
  );
  const activities = {
    confirmWorkerHealth,
    ...reviewRunMaintenance,
    ...reviewerMessages,
    sendReviewerMessage: emailDeliveryActivity(
      "reviewerMessage.send",
      reviewerMessages.sendReviewerMessage,
    ),
    failReviewerMessage: reported("reviewerMessage.fail", reviewerMessages.failReviewerMessage),
    reviewerMessageRetried: reported(
      "reviewerMessage.retried",
      reviewerMessages.reviewerMessageRetried,
    ),
    ...invitations,
    sendOrganizationInvitation: emailDeliveryActivity(
      "organizationInvitation.send",
      invitations.sendOrganizationInvitation,
    ),
    failOrganizationInvitation: reported(
      "organizationInvitation.fail",
      invitations.failOrganizationInvitation,
    ),
    reconcileOrganizationInvitations: reported("reconcile.organizationInvitations", () =>
      reconcileOrganizationInvitations({
        database: dependencies.database,
        ...dependencies.invitationDispatch,
      }),
    ),
    reconcileReviewerMessages: reported("reconcile.reviewerMessages", () =>
      reconcileReviewerMessages({
        database: dependencies.database,
        start: dependencies.reconcileReviewerMessage,
      }),
    ),
    reconcileConversations: reported("reconcile.conversations", () =>
      reconcileAssistantConversations(dependencies.assistant),
    ),
  };
  return { activities, executeReviewRun };
};

export type Activities = ReturnType<typeof createActivities>["activities"];

/** The reconcilers the reconcile workflow runs. */
export type ReconcileActivities = Pick<
  Activities,
  | "reconcileReviewerMessages"
  | "reconcileConversations"
  | "reconcileOrganizationInvitations"
  | "reconcileReviewRuns"
>;

const createReviewRunActivities = (
  database: DatabaseRunner,
  { start, ...deps }: WorkerActivityDependencies["aiReviews"],
): ReviewRunActivities & { reconcileReviewRuns: () => Promise<void> } => ({
  executeReviewRun: reported(
    "aiReviewRun.execute",
    (work: AiReviewRunInput["work"]) =>
      withHeartbeat((signal) => executeAiReviewRun(database, work, deps, signal)),
    (work) => work.traceparent,
  ),
  settleInterruptedReviewRun: reported("aiReviewRun.settle", (work: AiReviewRunWork) =>
    settleInterruptedAiReviewRun(database, work),
  ),
  reconcileReviewRuns: reported("reconcile.reviewRuns", () =>
    reconcileAiReviewRuns({ database, start }),
  ),
});
