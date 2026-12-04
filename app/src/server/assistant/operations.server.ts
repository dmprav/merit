import type { Conversation } from "@merit/assistant/conversation";
import type { AssistantCommand } from "@merit/assistant/wire";
import type { AssistantWork } from "@merit/assistant/workflow";
import type { Actor } from "@merit/identity";
import type { AiReviewRunWork } from "@merit/reviews/api";

type Command<Action extends AssistantCommand["action"]> = Extract<
  AssistantCommand,
  { action: Action }
>;

type QueuedCommand = Command<"start" | "approve" | "retry">;

type Address = [actor: Actor, workspace: string, id: string];

type ConversationOperation<Result> = (...address: Address) => Promise<Result>;

type WriteTurn<Action extends AssistantCommand["action"]> = (
  ...args: [...Address, input: Omit<Command<Action>, "action" | "id">]
) => Promise<Conversation | null>;

type ConsentChange = { enabled: boolean; ending: string[]; endingReviews?: AiReviewRunWork[] };

type ProviderSettings = {
  provider: string;
  model: string | null;
  configured: boolean;
  reviewConfigured: boolean;
};

type Dependencies = {
  settings: ProviderSettings;
  store: {
    getConsent: (actor: Actor, workspace: string) => Promise<boolean>;
    setConsent: (actor: Actor, workspace: string, enabled: boolean) => Promise<ConsentChange>;
    head: ConversationOperation<Pick<Conversation, "revision" | "status"> | null>;
  };
  turns: {
    start: WriteTurn<"start">;
    approve: WriteTurn<"approve">;
    retry: WriteTurn<"retry">;
    decline: WriteTurn<"decline">;
    open: ConversationOperation<Conversation | null>;
    stop: ConversationOperation<Conversation | null>;
    remove: ConversationOperation<boolean>;
  };
  wake: (work: AssistantWork) => Promise<boolean>;
  notifyStopped: (id: string) => Promise<void>;
  stopReviewWork?: (work: AiReviewRunWork) => Promise<unknown>;
};

const consentOperations = ({
  store,
  notifyStopped,
  stopReviewWork,
  settings,
}: Pick<Dependencies, "store" | "notifyStopped" | "stopReviewWork" | "settings">) => ({
  readSettings: async (actor: Actor, workspace: string) => ({
    ...settings,
    enabled: await store.getConsent(actor, workspace),
  }),
  setConsent: async (actor: Actor, workspace: string, requested: boolean) => {
    if (requested && !settings.configured && !settings.reviewConfigured) {
      return { status: "provider_unconfigured" } as const;
    }
    // The authorized consent change commits before we notify affected chats and reviews.
    const {
      enabled,
      ending,
      endingReviews = [],
    } = await store.setConsent(actor, workspace, requested);
    await Promise.all([
      ...ending.map(notifyStopped),
      ...endingReviews.map((run) => stopReviewWork?.(run)),
    ]);
    return { status: "saved", settings: { ...settings, enabled } } as const;
  },
});

export const createAssistantOperations = (dependencies: Dependencies) => {
  const { store, turns, wake, notifyStopped, settings } = dependencies;

  const wakeConversation = (actor: Actor, workspace: string, id: string) =>
    wake({ userId: actor.userId, workspaceSlug: workspace, conversationId: id });

  return {
    ...consentOperations(dependencies),
    enqueue: async (actor: Actor, workspace: string, input: QueuedCommand) => {
      if (!settings.configured) {
        return { status: "provider_unconfigured" } as const;
      }
      const snapshot =
        input.action === "start"
          ? await turns.start(actor, workspace, input.id, input)
          : input.action === "approve"
            ? await turns.approve(actor, workspace, input.id, input)
            : await turns.retry(actor, workspace, input.id, input);
      if (!snapshot) {
        return { status: "not_found" } as const;
      }
      await wakeConversation(actor, workspace, input.id);
      return { status: "accepted", snapshot } as const;
    },
    stop: async (actor: Actor, workspace: string, id: string) => {
      const snapshot = await turns.stop(actor, workspace, id);
      if (snapshot) {
        await notifyStopped(id);
      }
      return snapshot;
    },
    remove: async (actor: Actor, workspace: string, id: string) => {
      const removed = await turns.remove(actor, workspace, id);
      if (removed) {
        await notifyStopped(id);
      }
      return removed;
    },
    decline: async (actor: Actor, workspace: string, input: Command<"decline">) => {
      const snapshot = await turns.decline(actor, workspace, input.id, input);
      if (snapshot?.status === "running" && settings.configured) {
        await wakeConversation(actor, workspace, input.id);
      }
      return snapshot;
    },
    watchRead: (...address: Address) => {
      // Each stream can wake running work once, even if a later poll reopens the snapshot.
      let woken = false;
      return {
        open: async () => {
          const snapshot = await turns.open(...address);
          if (snapshot?.status === "running" && settings.configured && !woken) {
            woken = true;
            await wakeConversation(...address);
          }
          return snapshot;
        },
        poll: () => store.head(...address),
      };
    },
  };
};
