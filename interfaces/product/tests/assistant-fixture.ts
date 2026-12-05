import type { Conversation, Evidence, Summary } from "@merit/assistant/conversation";

import type { ConversationClient } from "../src/features/merit-ai/contracts";

export const applicationCitation = {
  key: "E1",
  kind: "application",
  recordId: "workshop",
  label: "Workshop Saturdays",
  version: "2",
};
export const assistantQuestion = "What changed on this application?";
export const assistantAnswer = "The applicant increased the requested amount to €22,000 [E1].";

export const emptyConversation = (): Conversation => ({
  id: "k3m9p2x7t4wq",
  revision: 0,
  status: "idle",
  messages: [],
  groups: [],
  progress: [],
});

export const answeredConversation = (): Conversation => ({
  ...emptyConversation(),
  revision: 2,
  status: "completed",
  messages: [
    { role: "user", text: assistantQuestion },
    { role: "assistant", text: assistantAnswer, citations: [applicationCitation] },
  ],
  progress: [{ name: "read_application", status: "ok", citations: [applicationCitation] }],
});

type OfferedAction = Conversation["groups"][number]["actions"][number];

export const offeredConversation = (
  delivery: Pick<OfferedAction["preview"], "effects" | "deliveryMode"> = {
    effects: ["Send a reviewer invitation by email."],
  },
  {
    status = "awaiting_approval",
    actionStatus = "waiting",
    canRetry = false,
  }: {
    status?: Conversation["status"];
    actionStatus?: OfferedAction["status"];
    canRetry?: boolean;
  } = {},
): Conversation => ({
  ...answeredConversation(),
  status,
  groups: [
    {
      id: "offer",
      actions: [
        {
          id: "invitation",
          status: actionStatus,
          canRetry,
          preview: {
            name: "invite_reviewer",
            input: { recipient: "Maya Thompson" },
            targets: [
              { kind: "application", id: "workshop", label: "Workshop Saturdays", version: "2" },
            ],
            ...delivery,
          },
        },
      ],
    },
  ],
});

const evidence: Evidence = {
  citation: applicationCitation,
  observations: [{ name: "read_application", input: {}, result: { requestedAmount: "€22,000" } }],
};

/** A saved-thread endpoint fixture shared by panel tests and its Storybook states. */
export const assistantFixture = (
  initial?: Conversation,
  stream?: ConversationClient["watch"],
): ConversationClient => {
  let current = initial ?? emptyConversation();

  const summary = (): Summary => ({
    id: current.id,
    status: current.status,
    title: current.messages[0]?.text ?? null,
    updatedAt: new Date().toISOString(),
    revision: current.revision,
  });

  return {
    resume: async () => (current.messages.length ? current.id : null),
    list: async () => (current.messages.length ? [summary()] : []),
    create: async () => (current = emptyConversation()),
    open: async () => current,
    evidence: async () => evidence,
    change: async (_id, action) => {
      if (action.action === "start") {
        current = {
          ...answeredConversation(),
          revision: current.revision + 1,
          messages: [
            ...current.messages,
            { role: "user", text: action.message, page: action.page },
            { role: "assistant", text: assistantAnswer, citations: [applicationCitation] },
          ],
        };
      } else if (action.action === "stop") {
        current = { ...current, status: "stopped", revision: current.revision + 1 };
      } else {
        current = {
          ...current,
          status: "completed",
          revision: current.revision + 1,
          groups: current.groups.map((group) => ({
            ...group,
            actions: group.actions.map((item) => ({
              ...item,
              status:
                action.action === "decline" ||
                (action.action === "approve" && !action.actionIds.includes(item.id))
                  ? "declined"
                  : "succeeded",
            })),
          })),
        };
      }
      return current;
    },
    watch: async (id, signal, publish) =>
      stream
        ? stream(id, signal, (snapshot) => {
            current = snapshot;
            publish(snapshot);
          })
        : new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          ),
  };
};
