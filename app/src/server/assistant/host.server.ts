import type { Actor } from "@merit/auth";
import type { Database } from "@merit/db";
import { createAssistantCatalog } from "@merit/mcp/assistant";
import {
  AssistantConversationBusy,
  AssistantStoreError,
  createAssistantStore,
} from "@merit/organizations/server/assistant";
import {
  deliverCommittedReviewerMessage,
  retryReviewerDelivery,
  type ReviewerDelivery,
} from "@merit/reviews/server/delivery";
import { reportError } from "@merit/telemetry/errors";

import { prepareOpenAiAttempt } from "../ai-provider-attempt.server";
import { createApplicationServices, toolIdentity, toolOperations } from "../services.server";
import type { AssistantWork } from "./conversation-work";
import { assistantJson, type AssistantCommand } from "./http.server";
import { createOpenAiAssistantModel } from "./openai.server";
import {
  AssistantRateLimited,
  AssistantTurnConflict,
  createAssistantTurns,
  type AssistantRuntimeCatalog,
} from "./turns.server";
import { watchAssistant } from "./watch.server";

/** What a turn needs to run, in the web server and in the worker that drives turns. */
export type AssistantRuntimeDependencies = Omit<
  Parameters<typeof createApplicationServices>[0],
  "identity"
> & {
  /** The origin of the workspace links Merit AI shows. */
  invitationOrigin: string;
};

type Dependencies = AssistantRuntimeDependencies & {
  /**
   * Wakes a conversation's workflow after a request changed it, starting the workflow when it
   * has none. It never rejects and answers false only when Temporal could not be reached; the
   * committed change stands and reconciliation starts the work later.
   */
  wakeConversation: (work: AssistantWork) => Promise<boolean>;
  /**
   * Wakes an existing workflow after Stop, Delete or withdrawn consent commits. It never rejects.
   */
  notifyConversationStopped: (conversationId: string) => Promise<void>;
};

type Config = { apiKey: string; model: string };

const catalogFor = (dependencies: AssistantRuntimeDependencies) => {
  const delivery = {
    database: dependencies.database,
    start: dependencies.startReviewerMessage,
  };

  return (
    actor: Actor,
    workspace: string,
    transaction?: Database,
    afterCommit?: (notify: () => Promise<unknown>) => void,
  ): AssistantRuntimeCatalog => {
    let ticket: ReviewerDelivery | undefined;

    const defer = (notify: AssistantRuntimeDependencies["startReviewWork"]) =>
      notify && afterCommit
        ? async (work: Parameters<typeof notify>[0]) => afterCommit(() => notify(work))
        : notify;

    const services = createApplicationServices({
      ...dependencies,
      startReviewWork: defer(dependencies.startReviewWork),
      stopReviewWork: defer(dependencies.stopReviewWork),
      database: transaction ? (use) => use(transaction) : dependencies.database,
      deferReviewerDelivery: transaction
        ? (pending) => {
            ticket = pending;
          }
        : undefined,
      identity: toolIdentity,
    });
    const tools = createAssistantCatalog(
      actor,
      workspace,
      {
        ...toolOperations(services, { linkBase: dependencies.invitationOrigin }),
        readWorkspace: services.organizations.readWorkspace,
      },
      dependencies.invitationOrigin,
    );
    return {
      ...tools,
      async execute(preview) {
        ticket = undefined;
        const result = await tools.execute(preview);
        return ticket ? { ...result, delivery: ticket } : result;
      },
      // The retry's own transaction, so the reset commits with the action returning to delivering.
      retryDelivery: async (pending) => {
        if (!transaction) {
          throw new Error("A delivery retry needs its transaction.");
        }
        await retryReviewerDelivery(transaction, pending);
      },
      deliver: (pending) => deliverCommittedReviewerMessage(delivery, actor.userId, pending),
    };
  };
};

type Backend = {
  store: ReturnType<typeof createAssistantStore>;
  turns: ReturnType<typeof createAssistantTurns>;
  wake: Dependencies["wakeConversation"];
  notifyStopped: Dependencies["notifyConversationStopped"];
  stopReviewWork: Dependencies["stopReviewWork"];
  model: string;
  configured: boolean;
};

type Settings = Extract<AssistantCommand, { action: "settings" | "set_consent" }>;

type Work = Extract<AssistantCommand, { action: "start" | "approve" | "retry" }>;

const missing = () => assistantJson({ status: "not_found" }, 404);

const unavailable = () => assistantJson({ status: "provider_unconfigured" }, 503);

const show = (value: unknown) => (value == null ? missing() : assistantJson(value));

const settings = async (
  { configured, model, store, notifyStopped, stopReviewWork }: Backend,
  actor: Actor,
  workspace: string,
  input: Settings,
) => {
  if (input.action === "set_consent" && input.enabled && !configured) {
    return unavailable();
  }
  if (input.action === "settings") {
    const enabled = await store.getConsent(actor, workspace);
    return assistantJson({ provider: "OpenAI", model: model || null, configured, enabled });
  }
  // Withdrawn consent ends every member's running chats in the workspace. The administrator's
  // own authorized change reports which ones, so no caller can list them without authority.
  const {
    enabled,
    ending,
    endingReviews = [],
  } = await store.setConsent(actor, workspace, input.enabled);
  await Promise.all([
    ...ending.map(notifyStopped),
    ...endingReviews.map((run) => stopReviewWork?.(run)),
  ]);
  return assistantJson({ provider: "OpenAI", model: model || null, configured, enabled });
};

const enqueue = async (
  { turns, wake, configured }: Backend,
  actor: Actor,
  workspace: string,
  input: Work,
) => {
  if (!configured) {
    return unavailable();
  }
  const snapshot =
    input.action === "start"
      ? await turns.start(actor, workspace, input.id, input)
      : input.action === "approve"
        ? await turns.approve(actor, workspace, input.id, input)
        : await turns.retry(actor, workspace, input.id, input);
  if (!snapshot) {
    return missing();
  }
  await wake({ userId: actor.userId, workspaceSlug: workspace, conversationId: input.id });
  return assistantJson(snapshot, 202);
};

const dispatch = async (
  backend: Backend,
  actor: Actor,
  workspace: string,
  input: AssistantCommand,
  signal: AbortSignal,
) => {
  const { turns } = backend;
  switch (input.action) {
    case "settings":
    case "set_consent":
      return settings(backend, actor, workspace, input);
    case "evidence":
      return show(await turns.evidence(actor, workspace, input.id, input.key));
    case "list":
      return assistantJson(await turns.list(actor, workspace));
    case "create":
      return backend.configured
        ? assistantJson(await turns.create(actor, workspace), 201)
        : unavailable();
    case "delete": {
      const removed = await turns.remove(actor, workspace, input.id);
      if (removed) {
        await backend.notifyStopped(input.id);
      }
      return removed ? assistantJson({ status: "deleted" }) : missing();
    }
    case "watch": {
      // Waking is idempotent: opening a stream on running work makes sure something drives it.
      let woken = false;
      return watchAssistant(
        {
          open: async () => {
            const snapshot = await turns.open(actor, workspace, input.id);
            if (snapshot?.status === "running" && backend.configured && !woken) {
              woken = true;
              await backend.wake({
                userId: actor.userId,
                workspaceSlug: workspace,
                conversationId: input.id,
              });
            }
            return snapshot;
          },
          poll: async () => {
            const row = await backend.store.read(actor, workspace, input.id);
            return row ? { revision: row.revision, status: row.status } : null;
          },
        },
        signal,
      );
    }
    case "open":
      return show(await turns.open(actor, workspace, input.id));
    case "stop": {
      const snapshot = await turns.stop(actor, workspace, input.id);
      if (snapshot) {
        await backend.notifyStopped(input.id);
      }
      return show(snapshot);
    }
    case "decline": {
      const snapshot = await turns.decline(actor, workspace, input.id, input);
      if (snapshot?.status === "running" && backend.configured) {
        await backend.wake({
          userId: actor.userId,
          workspaceSlug: workspace,
          conversationId: input.id,
        });
      }
      return show(snapshot);
    }
    default:
      return enqueue(backend, actor, workspace, input);
  }
};

/** The store and turns of Merit AI, built the same way for requests and for the turn worker. */
export const createAssistantRuntime = (
  dependencies: AssistantRuntimeDependencies,
  config: Config,
) => {
  const store = createAssistantStore(dependencies.database);
  const turns = createAssistantTurns({
    store,
    catalog: catalogFor(dependencies),
    model: createOpenAiAssistantModel(config),
    prepareAttempt: (tx, organizationId, attemptId, conversationId, turnNumber) =>
      prepareOpenAiAttempt(dependencies.database, tx, {
        organizationId,
        attemptId,
        conversationId,
        turnNumber,
        feature: "assistant",
        requestedModel: config.model,
      }),
  });
  return { store, turns, configured: Boolean(config.model && config.apiKey) };
};

export const createAssistantHost = (dependencies: Dependencies, config: Config) => {
  const { store, turns, configured } = createAssistantRuntime(dependencies, config);
  const backend = {
    configured,
    model: config.model,
    store,
    turns,
    wake: dependencies.wakeConversation,
    notifyStopped: dependencies.notifyConversationStopped,
    stopReviewWork: dependencies.stopReviewWork,
  };
  return {
    command: async (
      actor: Actor,
      workspace: string,
      input: AssistantCommand,
      signal: AbortSignal,
    ) => {
      try {
        return await dispatch(backend, actor, workspace, input, signal);
      } catch (error) {
        if (error instanceof AssistantTurnConflict) {
          return assistantJson({ status: "conflict" }, 409);
        }
        if (error instanceof AssistantRateLimited) {
          return assistantJson({ status: "rate_limited", reason: error.reason }, 429);
        }
        if (error instanceof AssistantConversationBusy) {
          return assistantJson({ status: "rate_limited", reason: "conversation" }, 429);
        }
        if (error instanceof AssistantStoreError) {
          return assistantJson({ status: error.code }, 403);
        }
        reportError(new Error("Assistant request failed."), {
          surface: "server",
          operation: "assistant.command",
        });
        return assistantJson({ status: "unavailable" }, 503);
      }
    },
  };
};
