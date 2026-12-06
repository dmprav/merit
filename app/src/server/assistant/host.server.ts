import { createAssistantCatalog } from "@merit/assistant-ai";
import {
  AssistantRateLimited,
  AssistantTurnConflict,
  createAssistantTurns,
  type AssistantRuntimeCatalog,
} from "@merit/assistant/server";
import {
  AssistantConversationBusy,
  AssistantStoreError,
  bindAssistantTurnStore,
  createAssistantStore,
} from "@merit/assistant/server/store";
import type { AssistantCommand } from "@merit/assistant/wire";
import type { AssistantWork } from "@merit/assistant/workflow";
import type { Database } from "@merit/db";
import type { Actor } from "@merit/identity";
import { providerDisplayName } from "@merit/organizations/domain/provider-attempt";
import {
  deliverCommittedReviewerMessage,
  retryReviewerDelivery,
} from "@merit/reviews/server/delivery";
import { reportError } from "@merit/telemetry/errors";

import { createProviderAdapter } from "../ai-providers/adapter.server";
import {
  prepareAiAttempt,
  type AiProviderObserver,
} from "../ai-providers/ai-provider-attempt.server";
import type { AiProviderConfig } from "../runtime-config.server";
import { createToolOperations, type GrantServiceDependencies } from "../services.server";
import { assistantJson } from "./http.server";
import { createAssistantOperations } from "./operations.server";
import { createAssistantWatch } from "./watch.server";

/** What a turn needs to run, in the web server and in the worker that drives turns. */
export type AssistantRuntimeDependencies = GrantServiceDependencies & {
  observeProvider?: AiProviderObserver;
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
    const defer = (notify: AssistantRuntimeDependencies["startReviewWork"]) =>
      notify && afterCommit
        ? async (work: Parameters<typeof notify>[0]) => afterCommit(() => notify(work))
        : notify;

    const operations = createToolOperations(
      {
        ...dependencies,
        startReviewWork: defer(dependencies.startReviewWork),
        stopReviewWork: defer(dependencies.stopReviewWork),
        database: transaction ? (use) => use(transaction) : dependencies.database,
      },
      { linkBase: dependencies.invitationOrigin, deferReviewerDelivery: transaction !== undefined },
    );
    const tools = createAssistantCatalog(actor, workspace, {
      ...operations,
      readWorkspace: operations.organizations.readWorkspace,
    });
    return {
      ...tools,
      // The retry's own transaction, so the reset commits with the action returning to delivering.
      retryDelivery: async (pending) => {
        if (!transaction) {
          throw new Error("A delivery retry needs its transaction.");
        }
        return retryReviewerDelivery(transaction, pending);
      },
      deliver: (pending) => deliverCommittedReviewerMessage(delivery, actor.userId, pending),
    };
  };
};

type Backend = {
  operations: ReturnType<typeof createAssistantOperations>;
  watch: ReturnType<typeof createAssistantWatch>;
  turns: ReturnType<typeof createAssistantTurns>;
  configured: boolean;
};

const missing = () => assistantJson({ status: "not_found" }, 404);

const unavailable = () => assistantJson({ status: "provider_unconfigured" }, 503);

const show = (value: unknown) => (value == null ? missing() : assistantJson(value));

const dispatch = async (
  backend: Backend,
  actor: Actor,
  workspace: string,
  input: AssistantCommand,
  signal: AbortSignal,
) => {
  const { turns, operations } = backend;
  switch (input.action) {
    case "settings":
      return assistantJson(await operations.readSettings(actor, workspace));
    case "set_consent": {
      const result = await operations.setConsent(actor, workspace, input.enabled);
      return result.status === "saved" ? assistantJson(result.settings) : unavailable();
    }
    case "evidence":
      return show(await turns.evidence(actor, workspace, input.id, input.key));
    case "resume":
      return assistantJson({ id: await turns.resume(actor, workspace) });
    case "list":
      return assistantJson(
        await turns.list(actor, workspace, { limit: input.limit, after: input.after }),
      );
    case "create":
      return backend.configured
        ? assistantJson(await turns.create(actor, workspace), 201)
        : unavailable();
    case "delete":
      return (await operations.remove(actor, workspace, input.id))
        ? assistantJson({ status: "deleted" })
        : missing();
    case "watch":
      return backend.watch(operations.watchRead(actor, workspace, input.id), signal);
    case "open":
      return show(await turns.open(actor, workspace, input.id));
    case "stop":
      return show(await operations.stop(actor, workspace, input.id));
    case "decline":
      return show(await operations.decline(actor, workspace, input));
    default: {
      const result = await operations.enqueue(actor, workspace, input);
      switch (result.status) {
        case "provider_unconfigured":
          return unavailable();
        case "not_found":
          return missing();
        case "accepted":
          return assistantJson(result.snapshot, 202);
      }
    }
  }
};

/** The store and turns of Merit AI, built the same way for requests and for the turn worker. */
export const createAssistantRuntime = (
  dependencies: AssistantRuntimeDependencies,
  config: AiProviderConfig,
) => {
  const store = createAssistantStore(dependencies.database);
  const catalog = catalogFor(dependencies);
  const turnStore = bindAssistantTurnStore({
    store,
    catalog,
    prepareAttempt: (tx, organizationId, attemptId, conversationId, turnNumber) =>
      prepareAiAttempt(
        dependencies.database,
        tx,
        {
          organizationId,
          attemptId,
          conversationId,
          turnNumber,
          feature: "assistant",
          requestedModel: config.model,
        },
        config.provider,
        dependencies.observeProvider,
      ),
  });
  const turns = createAssistantTurns({
    store: turnStore,
    catalog,
    model: createProviderAdapter(config).assistant,
  });
  return { store, turns, configured: Boolean(config.model && config.apiKey) };
};

export const createAssistantHost = (dependencies: Dependencies, config: AiProviderConfig) => {
  const { store, turns, configured } = createAssistantRuntime(dependencies, config);
  const operations = createAssistantOperations({
    settings: {
      provider: providerDisplayName[config.provider],
      model: config.model || null,
      configured,
      reviewConfigured: Boolean(dependencies.aiReviewProvider),
    },
    store,
    turns,
    wake: dependencies.wakeConversation,
    notifyStopped: dependencies.notifyConversationStopped,
    stopReviewWork: dependencies.stopReviewWork,
  });
  const backend = { configured, operations, turns, watch: createAssistantWatch() };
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
          return assistantJson(
            {
              status: "rate_limited",
              reason: error.reason,
              ...(error.retryAt && { retryAt: error.retryAt }),
            },
            429,
          );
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
