import type { AssistantWork } from "@merit/assistant/workflow";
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
  listPendingAiReviewRuns,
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
  assistant: {
    /** False when no model is configured: nothing is started. */
    configured: boolean;
    /**
     * The privileged read of conversations a worker still has to drive, across workspaces, in pages
     * by conversation ID, including outstanding receipts after a turn has ended.
     */
    needingWork: (
      limit: number,
      after?: string,
    ) => Promise<Array<{ userId: string; workspaceSlug: string; id: string }>>;
    /** Wakes a conversation's workflow, starting it when it has none; false when that failed. */
    wake: (work: AssistantWork) => Promise<boolean>;
  };
};

const reconcilePage = 100;

/**
 * Wake each conversation with active work or an outstanding receipt.
 * Signal an existing workflow or start one after a crash or outage. It returns counts only; the workflow reads the rest from
 * Postgres under the owner's current access.
 */
const reconcileConversations = async ({
  assistant,
}: Pick<WorkerActivityDependencies, "assistant">) => {
  if (!assistant.configured) {
    return { listed: 0, started: 0 };
  }
  let after: string | undefined;
  let listed = 0;
  let started = 0;
  for (;;) {
    const page = await assistant.needingWork(reconcilePage, after);
    for (const { userId, workspaceSlug, id } of page) {
      listed += 1;
      if (await assistant.wake({ userId, workspaceSlug, conversationId: id })) {
        started += 1;
      }
    }
    const last = page.at(-1);
    if (!last || page.length < reconcilePage) {
      return { listed, started };
    }
    after = last.id;
  }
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
      reconcileConversations(dependencies),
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
  reconcileReviewRuns: reported("reconcile.reviewRuns", async () => {
    const limit = 100;
    let after: AiReviewRunWork | undefined;
    for (;;) {
      const page = await database((db) => listPendingAiReviewRuns(db, after, limit));
      for (const work of page) {
        await start(work);
      }
      after = page.at(-1);
      if (page.length < limit || !after) {
        return;
      }
    }
  }),
});
