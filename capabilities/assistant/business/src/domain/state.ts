import { z } from "zod";

import {
  assistantCitationSchema,
  assistantDependencySchema,
  assistantPreviewSchema,
  deliveryTicketSchema,
  type AssistantReceipt,
} from "./tools";

/** Why a turn failed: the shared allowance ran out (and when it frees up), or one step broke. */
export const failure = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("limit"), retryAt: z.iso.datetime().optional() }),
  z.object({ kind: z.literal("step") }),
]);

export type ConversationFailure = z.infer<typeof failure>;

const fields = z.record(z.string(), z.unknown());
const source = assistantCitationSchema.extend({ key: z.string() });
const observation = z.object({ name: z.string(), input: fields, result: fields });
export const savedEvidenceSchema = z.object({
  citation: source,
  observations: z.array(observation),
});
export const conversationMessage = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), text: z.string(), page: z.string().optional() }),
  z.object({ role: z.literal("assistant"), text: z.string(), citations: z.array(source) }),
  observation.extend({
    role: z.literal("tool"),
    callId: z.string().optional(),
    citations: z.array(source),
  }),
]);
export const actionStatuses = [
  "waiting",
  "approved",
  "delivering",
  "reviewing",
  "succeeded",
  "failed",
  "stale",
  "declined",
  "stopped",
] as const;

const action = z.object({
  id: z.string(),
  preview: assistantPreviewSchema,
  status: z.enum(actionStatuses),
  result: fields.optional(),
  retry: assistantPreviewSchema.optional(),
  delivery: deliveryTicketSchema.optional(),
  resendOnly: z.literal(true).optional(),
  returnToStopped: z.literal(true).optional(),
  deliveryAttempt: z
    .object({ id: z.string(), until: z.number().optional(), errors: z.number().optional() })
    .optional(),
});
const group = z.object({
  id: z.string(),
  actions: z.array(action),
  /** A worker only needs these facts about actions that cannot advance. */
  settled: z
    .array(
      z.object({
        id: z.string(),
        status: z.enum(["succeeded", "failed", "stale", "declined", "stopped"]),
        position: z.number().int().nonnegative(),
      }),
    )
    .optional(),
});
export const conversationState = z.object({
  messages: z.array(conversationMessage),
  /** Only a worker projection carries positions. A full checkpoint keeps its natural array indices. */
  historyWindow: z
    .object({
      positions: z.array(z.number().int().nonnegative()),
      total: z.number().int().nonnegative(),
      turns: z.number().int().nonnegative(),
    })
    .optional(),
  sources: z.array(source),
  dependencies: z.array(assistantDependencySchema),
  groups: z.array(group),
  deferred: z
    .array(
      z.object({ id: z.string(), name: z.string(), input: fields, after: z.array(z.string()) }),
    )
    .default([]),
  partialFailure: z.boolean().default(false),
  /** Record ids this conversation may read without another approval. */
  scope: z.array(z.string()).default([]),
  /** Record-body reads already performed in the current turn. */
  bodyReads: z.number().int().nonnegative().default(0),
  lastInteractionAt: z.iso.datetime().optional(),
  steps: z.number().int().nonnegative(),
  error: z.string().optional(),
  failure: failure.optional(),
  modelAttempt: z
    .object({
      id: z.string(),
      until: z.number().int(),
      /** How many messages the request was sent with; later receipts are evidence it never saw. */
      sent: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

export type ConversationState = z.infer<typeof conversationState>;

export type Message = z.infer<typeof conversationMessage>;

export type HistoryWindow = NonNullable<ConversationState["historyWindow"]>;

export const messagePosition = (index: number, window?: HistoryWindow) =>
  window ? (window.positions[index] ?? window.total + index - window.positions.length) : index;

export const turnCount = (state: ConversationState) => {
  const window = state.historyWindow;
  const appended = window ? state.messages.slice(window.positions.length) : state.messages;
  return (window?.turns ?? 0) + appended.filter((item) => item.role === "user").length;
};

export type Action = z.infer<typeof action>;

/** Record a failed turn's message and kind together, replacing any earlier failure. */
export const failTurn = (
  state: ConversationState,
  error: string,
  reason: ConversationFailure = { kind: "step" },
) => {
  state.error = error;
  state.failure = reason;
};

/** Forget the last failed turn's message and kind together. */
export const clearFailure = (state: ConversationState) => {
  delete state.error;
  delete state.failure;
};

export const initialState = (): ConversationState => ({
  messages: [],
  sources: [],
  dependencies: [],
  groups: [],
  deferred: [],
  partialFailure: false,
  scope: [],
  bodyReads: 0,
  steps: 0,
});

export const newAction = (
  preview: Action["preview"],
  id: string = crypto.randomUUID(),
): Action => ({
  id,
  preview,
  status: "waiting",
});

export const recordReceipt = (
  state: ConversationState,
  name: string,
  input: Record<string, unknown>,
  receipt: AssistantReceipt,
  callId?: string,
) => {
  for (const requirement of receipt.dependencies) {
    if (
      !state.dependencies.some(
        (existing) => JSON.stringify(existing) === JSON.stringify(requirement),
      )
    ) {
      state.dependencies.push(requirement);
    }
  }
  const citations = receipt.citations.map((citation) => {
    const known = state.sources.find(
      (item) =>
        item.kind === citation.kind &&
        item.recordId === citation.recordId &&
        item.version === citation.version,
    );
    if (known) {
      return known;
    }
    const item = { ...citation, key: `E${state.sources.length + 1}` };
    state.sources.push(item);
    return item;
  });
  state.messages.push({ role: "tool", callId, name, input, result: receipt.result, citations });
};

const recordIdentity = (item: z.infer<typeof source>) => JSON.stringify([item.kind, item.recordId]);

/**
 * Record the model's answer. It must cite the evidence the model was shown. `sent` is how many
 * messages the request carried: a receipt written after that, such as a stopped review's outcome
 * recorded while the model worked, is evidence the model never saw and is not required of it.
 * The answer is appended after such a receipt, which stays in place.
 */
export const recordAnswer = (
  state: ConversationState,
  text: string,
  {
    clarification = false,
    sent = messagePosition(state.messages.length, state.historyWindow),
  }: { clarification?: boolean; sent?: number } = {},
) => {
  const keys = new Set(Array.from(text.matchAll(/\[(E\d+)\]/g), (match) => match[1]));
  const citations = state.sources.filter((item) => keys.has(item.key));
  const since = state.messages.findLastIndex((entry) => entry.role === "user");
  const observed = state.messages
    .slice(since + 1)
    .filter((_item, index) => messagePosition(since + 1 + index, state.historyWindow) < sent)
    .flatMap((entry) => (entry.role === "tool" ? entry.citations : []));
  if (keys.size !== citations.length || (!clarification && observed.length > 0 && !keys.size)) {
    return false;
  }
  // A historical citation can stand alone unless this turn inspected another version
  // of the same record. Comparing versions or explicitly reopening the old one supports it.
  const supported = new Set(observed.filter((item) => keys.has(item.key)).map(recordIdentity));
  const unconfirmed = new Set(citations.map(recordIdentity).filter((id) => !supported.has(id)));
  if (observed.some((item) => unconfirmed.has(recordIdentity(item)))) {
    return false;
  }
  state.messages.push({ role: "assistant", text, citations });
  state.lastInteractionAt = new Date().toISOString();
  return true;
};

export const savedEvidence = (state: ConversationState, key: string) => {
  const citation = state.sources.find((source) => source.key === key);
  if (!citation) {
    return null;
  }
  const observations = state.messages.flatMap((item) =>
    item.role === "tool" && item.citations.some((source) => source.key === key)
      ? [{ name: item.name, input: item.input, result: item.result }]
      : [],
  );
  return { citation, observations };
};

/** A committed message whose worker may still record its outcome after Stop. */
export const unsettledDelivery = (state: ConversationState) =>
  state.groups
    .flatMap((group) => group.actions)
    .find((action) => action.status === "stopped" && action.delivery && action.deliveryAttempt);

export const publicState = (state: ConversationState, allowRetry: boolean) => ({
  messages: state.messages.filter((entry) => entry.role !== "tool"),
  ...(unsettledDelivery(state) && { pendingDelivery: true as const }),
  groups: state.groups.map((item) => ({
    id: item.id,
    actions: item.actions.map(
      ({
        retry,
        delivery,
        deliveryAttempt: _attempt,
        resendOnly: _resendOnly,
        returnToStopped: _returnToStopped,
        ...action
      }) => ({
        ...action,
        canRetry: allowRetry && action.status === "failed" && Boolean(retry || delivery),
      }),
    ),
  })),
  progress: state.messages
    .filter((entry) => entry.role === "tool")
    .map(({ name, result, citations }) => ({ name, status: result.status, citations })),
  error: state.error,
  ...(state.failure && { failure: state.failure }),
});

/**
 * Leave a committed delivery stopped and unconfirmed. Its ticket and attempt stay, so the stopped
 * conversation records whether the email was sent once it settles.
 */
export const leaveUnconfirmed = (
  action: Action,
  attempt: NonNullable<Action["deliveryAttempt"]>,
) => {
  action.deliveryAttempt = attempt;
  action.result = { ...action.result, delivery: "unconfirmed" };
  action.status = "stopped";
};

export const stopActions = (state: ConversationState) => {
  delete state.modelAttempt;
  state.deferred = [];
  for (const action of state.groups.flatMap((item) => item.actions)) {
    if (action.status === "delivering" && action.delivery) {
      // The message is committed and still sends.
      leaveUnconfirmed(action, action.deliveryAttempt ?? { id: action.id });
    }
    if (["approved", "waiting", "delivering"].includes(action.status)) {
      action.status = "stopped";
    }
  }
};
