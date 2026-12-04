import { createServerAnalytics } from "@merit/analytics/server";
import { createWorkflowClient, readTemporalConfig, type TemporalConfig } from "@merit/workflows";

import {
  prepareAiAttempt,
  type AiProviderObserver,
} from "../server/ai-providers/ai-provider-attempt.server";
import { createAiReviewer } from "../server/ai-providers/ai-reviewer.server";
import { createAssistantRuntime } from "../server/assistant/host.server";
import {
  assistantTurnConcurrency,
  readWorkSettings,
} from "../server/background-work-config.server";
import { createBackgroundWork } from "../server/background-work.server";
import { createRuntimeDatabasePool } from "../server/database-pool.server";
import { createEmailSender } from "../server/email/email-delivery.server";
import {
  readAiProviderConfig,
  readAppOrigin,
  readInvitationKey,
  readWorkerDatabaseUrl,
} from "../server/runtime-config.server";
import { createActivities } from "./activities";
import { createAssistantActivities } from "./assistant-activities";
import { organizationInvitationDelivery, reviewerMessageDelivery } from "./delivery";

type Environment = Readonly<Record<string, string | undefined>>;

const workerEmailSender = (env: Environment, local: boolean) =>
  createEmailSender({
    from: env.EMAIL_FROM ?? (local ? "invitations@merit.local" : ""),
    resendKey: env.RESEND_API_KEY ?? "",
    mailpitUrl: local ? (env.MAILPIT_URL ?? "http://127.0.0.1:8025") : undefined,
  });

/**
 * Everything the worker's activities need, read from the environment the way the web server
 * reads it. `local` is true only for development and preview.
 */
export const createWorkerRuntime = (
  environment: Environment,
  observeProvider?: AiProviderObserver,
) => {
  const env = { ...environment };
  const local = env.MERIT_LOCAL_WORKER === "1";
  const preview = env.MERIT_LOCAL_PREVIEW === "1";
  const config: TemporalConfig = readTemporalConfig(env, { local });
  const invitationOrigin = readAppOrigin(env, { local: local || preview, preview });
  const pool = createRuntimeDatabasePool(readWorkerDatabaseUrl(env, local));
  const database = pool.run;
  const client = createWorkflowClient(config);
  const sendEmail = workerEmailSender(env, local);
  const queues = readWorkSettings(env);
  const background = createBackgroundWork({
    client: () => client,
    taskQueue: queues.taskQueue,
    turnTaskQueue: queues.turnTaskQueue,
  });
  const modelProvider = readAiProviderConfig(env);

  const invitationKeyring = readInvitationKey(env, local || preview);

  const invitationKey = () => invitationKeyring;

  const analytics = createServerAnalytics({
    apiKey: env.VITE_POSTHOG_KEY,
    host: env.VITE_POSTHOG_HOST,
  });
  const reviewConfig = readAiProviderConfig(env, "ai_review");
  const reviewer = createAiReviewer(reviewConfig);
  // Turns run here, so this process owns what a turn's grant changes report and deliver.
  const assistant = createAssistantRuntime(
    {
      database,
      analytics,
      startReviewWork: background.startReviewWork,
      stopReviewWork: background.stopReviewWork,
      startReviewerMessage: background.startReviewerMessage,
      invitationOrigin,
      aiReviewProvider: reviewer,
      observeProvider,
    },
    modelProvider,
  );
  const delivery = { database, invitationOrigin, sendEmail };
  const { activities, executeReviewRun } = createActivities({
    database,
    aiReviews: {
      reviewer,
      prepareAttempt: (tx, identity) =>
        prepareAiAttempt(database, tx, identity, reviewConfig.provider, observeProvider),
      start: background.startReviewWork,
      onSaved: (workspace) =>
        analytics?.captureGrantOutcome({ event: "ai_review_saved", ...workspace }),
    },
    assistant: {
      configured: assistant.configured,
      needingWork: assistant.store.needingWork,
      wake: background.wakeAssistantConversation,
    },
    reviewerMessages: reviewerMessageDelivery(delivery),
    invitations: organizationInvitationDelivery(delivery),
    invitationDispatch: { invitationKey, start: background.startOrganizationInvitation },
    reconcileReviewerMessage: background.reconcileReviewerMessage,
  });
  const activityQueues = [
    {
      taskQueue: queues.turnTaskQueue,
      activities: { ...createAssistantActivities(assistant), executeReviewRun },
      maxConcurrentActivities: assistantTurnConcurrency,
    },
  ];
  return {
    config,
    close: async () => {
      await Promise.all([pool.close(), client.connection.close()]);
    },
    client,
    activities,
    activityQueues,
    queues,
  };
};
