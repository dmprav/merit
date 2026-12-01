import { randomUUID } from "node:crypto";

import { isBodyRead } from "./scope.server";
import type { Action, ConversationState } from "./state";

/**
 * A failed record read is requested again on a later turn. Retry rebuilds a write preview, which
 * these tools do not have.
 */
export const recoverablePreview = (name: string, preview: Action["preview"]) =>
  isBodyRead(name) ? undefined : preview;

/**
 * One extra call of these tools is a different decision from the write beside it, so each action
 * is its own preview group. Publication's destructive hint also marks ordinary edits, which still
 * batch with the same tool.
 */
export const soloApprovalTools = new Set<string>([
  "delete_application",
  "delete_funding_round",
  "discard_application_revision",
  "publish_application_revision",
  "record_committee_decision",
  "reinstate_application",
  "run_ai_review",
  "submit_reviewer_assessment",
  "withdraw_application",
]);

export const writeBatchCap = 8;

const readBatchCap = 32;

/** One tool name per group, in the order the tools were first requested, capped by blast radius. */
export const groupActions = (actions: Action[]): Action[][] => {
  const order: string[] = [];
  const buckets = new Map<string, Action[]>();
  for (const action of actions) {
    const name = action.preview.name;
    const bucket = buckets.get(name);
    if (bucket) {
      bucket.push(action);
    } else {
      order.push(name);
      buckets.set(name, [action]);
    }
  }
  const groups: Action[][] = [];
  for (const name of order) {
    const bucket = buckets.get(name) ?? [];
    const cap = soloApprovalTools.has(name) ? 1 : isBodyRead(name) ? readBatchCap : writeBatchCap;
    for (let index = 0; index < bucket.length; index += cap) {
      groups.push(bucket.slice(index, index + cap));
    }
  }
  return groups;
};

export const pushGroups = (state: ConversationState, actions: Action[]) => {
  for (const grouped of groupActions(actions)) {
    state.groups.push({ id: randomUUID(), actions: grouped });
  }
};
