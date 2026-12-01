import { randomUUID } from "node:crypto";

import { change, type Access, type AssistantRuntimeCatalog, type Stored } from "./access.server";
import { disposition, nextAction } from "./dispatch.server";
import {
  conversationState,
  recordReceipt,
  type Action,
  type ConversationState,
  type DeliveryTicket,
} from "./state";

type DeliveryOutcome = Awaited<ReturnType<AssistantRuntimeCatalog["deliver"]>>;

const deliveryOutcome = (
  state: ConversationState,
  row: Stored,
  group: ConversationState["groups"][number],
  action: Action,
  status: Exclude<DeliveryOutcome, "pending">,
) => {
  const wasPending = action.status === "delivering";
  delete action.deliveryAttempt;
  action.result = { ...action.result, delivery: status };
  action.status = status === "sent" ? "succeeded" : "failed";
  if (status === "unavailable") {
    delete action.delivery;
  }
  recordReceipt(state, action.preview.name, action.preview.input, {
    result: { status: action.status, delivery: status },
    dependencies: [],
    citations: [],
  });
  return wasPending && row.status === "running"
    ? disposition(state, group)
    : change(state, row.status);
};

/** Consecutive failed reads of a message before the delivery is recorded as failed. */
const failedReadLimit = 10;

type Settlement = "unchanged" | "saved" | "recorded";

/**
 * The action Stop left with a started delivery and no recorded outcome. Stop keeps its ticket and
 * attempt, so the conversation can still record whether the email was sent.
 */
export const unsettledDelivery = (state: ConversationState) =>
  state.groups
    .flatMap((group) => group.actions)
    .find((action) => action.status === "stopped" && action.delivery && action.deliveryAttempt);

const ask = (access: Access, ticket: DeliveryTicket) =>
  access
    .catalog()
    .deliver(ticket)
    // A read that failed says nothing about the message; the next step asks again.
    .catch(() => "error" as const);

/** Apply each response to the matching attempt and its consecutive error count under one lock. */
const record = async (
  access: Access,
  attemptId: string,
  outcome: DeliveryOutcome | "error",
): Promise<Settlement> => {
  let settlement: Settlement = "unchanged";
  const result = await access.locked("latest", (state, _tools, _prepare, row) => {
    const group = state.groups.find((item) =>
      item.actions.some((action) => action.deliveryAttempt?.id === attemptId),
    );
    const action = group?.actions.find((item) => item.deliveryAttempt?.id === attemptId);
    if (!group || !action?.deliveryAttempt) {
      return null;
    }
    const attempt = action.deliveryAttempt;
    const errors = attempt.errors ?? 0;
    if (outcome === "pending") {
      if (!errors) {
        return null;
      }
      delete attempt.errors;
    } else if (outcome === "error" && errors + 1 < failedReadLimit) {
      attempt.errors = errors + 1;
    } else {
      settlement = "recorded";
      return deliveryOutcome(state, row, group, action, outcome === "error" ? "failed" : outcome);
    }
    settlement = "saved";
    return change(state, row.status);
  });
  return result ? settlement : "unchanged";
};

/**
 * Settle a delivery after Stop: ask where the message stands and record the outcome once it is
 * final. This is all a stopped conversation does, so Stop never leaves the email unaccounted for.
 */
export const settleStopped = async (access: Access, row: Stored) => {
  const action = unsettledDelivery(conversationState.parse(row.state));
  if (!action?.delivery || !action.deliveryAttempt) {
    return "unchanged";
  }
  return record(access, action.deliveryAttempt.id, await ask(access, action.delivery));
};

/**
 * One delivery step. It never waits for the email: the reviewer-message workflow sends it, and
 * each step asks where the message stands. A pending answer clears any read errors and the
 * conversation waits for its next wake with the action still delivering. A final status is recorded once.
 */
export const deliverNext = async (access: Access, row: Stored) => {
  const next = nextAction(conversationState.parse(row.state));
  const existing = next?.action.deliveryAttempt;
  if (existing && next.action.delivery) {
    return (
      (await record(access, existing.id, await ask(access, next.action.delivery))) === "recorded"
    );
  }
  const id = randomUUID();
  const claimed = await access.locked(row, (state) => {
    const pending = nextAction(state);
    if (!pending?.action.delivery || pending.action.status !== "delivering") {
      throw new Error("No pending delivery.");
    }
    pending.action.deliveryAttempt = { id };
    return change(state, "running");
  });
  if (!claimed) {
    return false;
  }
  const sent: { outcome?: ReturnType<typeof ask> } = {};
  // A concurrent Stop or Delete can invalidate the durable claim before the message is touched.
  // Start the pool-backed operation under this last gate, then release the chat lock.
  const dispatched = await access.locked(claimed, (state) => {
    const pending = nextAction(state);
    if (!pending?.action.delivery || pending.action.deliveryAttempt?.id !== id) {
      throw new Error("No claimed delivery.");
    }
    sent.outcome = ask(access, pending.action.delivery);
    return change(state, "running");
  });
  if (!dispatched || !sent.outcome) {
    return false;
  }
  return (await record(access, id, await sent.outcome)) === "recorded";
};
