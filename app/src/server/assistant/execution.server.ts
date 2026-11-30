import { randomUUID } from "node:crypto";

import { providerAdmissionLimits } from "@merit/organizations/domain";

import { change, type Access, type AssistantRuntimeCatalog, type Stored } from "./access.server";
import { applyReceipt, disposition, failNext, nextAction, type Receipt } from "./dispatch.server";
import { beginModelRequest, endModelRequest } from "./model-request.server";
import { conversationState, recordReceipt, type ConversationState } from "./state";

/**
 * How long a claim holds an action: the provider timeout plus the two short transactions around it
 * and a margin. Past it the worker is presumed dead and the action is reported as failed.
 */
const claimWindowMs = providerAdmissionLimits.leaseWindowMs;

/** The group and action that hold this claim, wherever Stop has left them. */
const claimed = (state: ConversationState, claim: string) => {
  for (const group of state.groups) {
    const action = group.actions.find((item) => item.executing?.id === claim);
    if (action) {
      return { group, action };
    }
  }
  return null;
};

/**
 * The action of this run identity whose claim was already settled without its review: one Stop
 * stopped, or one expiry recovery reported failed while its retry is still on offer. A review its
 * run saved after that settlement belongs to it, so the outcome is not lost. A failed action whose
 * retry was taken up has been superseded and is left alone.
 */
const settledLate = (state: ConversationState, runId: unknown) => {
  for (const group of state.groups) {
    const action = group.actions.find(
      (item) =>
        !item.executing &&
        (item.status === "stopped" || (item.status === "failed" && item.retry)) &&
        item.preview.name === "run_ai_review" &&
        item.preview.input.runId === runId,
    );
    if (action) {
      return { group, action };
    }
  }
  return null;
};

/**
 * Apply the outcome of a claimed run under a short lock. The claim decides: an action Stop
 * stopped keeps its place, but a review that committed before Stop took effect is a success, so
 * its receipt is recorded and a retry cannot save it twice. A stopped action whose run saved
 * nothing stays stopped. The same holds when the claim was settled first (stopped, or reported failed on expiry) and the
 * review committed afterwards: both orders end with the action succeeded.
 */
const applyOutcome = async (
  state: ConversationState,
  catalog: Parameters<typeof applyReceipt>[1],
  claim: string,
  status: Stored["status"],
  receipt?: Receipt,
  runId?: unknown,
) => {
  // Recovery may have settled the claim of a stopped action before its run committed; the review
  // that run saved still makes the action succeeded.
  const found =
    claimed(state, claim) ??
    (receipt?.result.status === "ok" && runId !== undefined ? settledLate(state, runId) : null);
  if (!found) {
    return change(state, status);
  }
  const { group, action } = found;
  delete action.executing;
  if (action.status === "stopped" || action.status === "failed") {
    if (receipt?.result.status === "ok") {
      recordReceipt(state, action.preview.name, action.preview.input, {
        ...receipt,
        result: { ...receipt.result, phase: "execution" },
      });
      action.result = receipt.result;
      action.status = "succeeded";
      delete action.retry;
    }
    return change(state, status);
  }
  if (!receipt) {
    action.status = "failed";
    action.result = { status: "failed" };
    action.retry = action.preview;
    recordReceipt(state, action.preview.name, action.preview.input, {
      result: { status: "failed", phase: "execution" },
      dependencies: [],
      citations: [],
    });
    return disposition(state, group);
  }
  return applyReceipt(state, catalog, group, action, receipt);
};

/**
 * The outcome of a run the database already holds must reach the conversation even when it moved
 * on meanwhile, so read it again after a lost revision race.
 */
const record = async (access: Access, claim: string, runId: unknown, receipt?: Receipt) => {
  for (;;) {
    const row = await access.read();
    const state = row && conversationState.parse(row.state);
    if (
      !row ||
      !state ||
      !(claimed(state, claim) || (receipt?.result.status === "ok" && settledLate(state, runId)))
    ) {
      return false;
    }
    if (
      await access.locked(row, (current, tools) =>
        applyOutcome(current, tools, claim, row.status, receipt, runId),
      )
    ) {
      return true;
    }
    if (!(await access.consent())) {
      return false;
    }
  }
};

/**
 * An expired claim: the worker that held it is presumed dead. It may have saved before it died, so
 * look for the review under the action's run identity first and record the action as succeeded
 * with it. Nothing is run again. Only when none exists is the action reported as failed.
 */
const reconcileExpired = async (
  state: ConversationState,
  tools: AssistantRuntimeCatalog,
  status: Stored["status"],
) => {
  const next = nextAction(state);
  const claim = next?.action.executing?.id;
  const saved = claim && next ? await tools.recover(next.action.preview) : undefined;
  return claim && saved ? applyOutcome(state, tools, claim, status, saved) : failNext(state);
};

/** A stopped action that still holds a claim: its worker has not reported, or died before it could. */
export const stoppedClaim = (state: ConversationState) =>
  state.groups
    .flatMap((group) => group.actions)
    .find((action) => action.status === "stopped" && action.executing);

/**
 * Settle a stopped action whose claim lapsed. The worker may have committed the review before it
 * died, so look for it under the action's run identity: if it exists the action succeeded with
 * it, without calling the provider; otherwise it stays stopped and the claim is released.
 */
export const settleStoppedClaim = async (access: Access, row: Stored) => {
  const action = stoppedClaim(conversationState.parse(row.state));
  const claim = action?.executing;
  if (!action || !claim || claim.until > Date.now()) {
    return false;
  }
  return Boolean(
    await access.locked(row, async (state, tools) => {
      const held = claimed(state, claim.id);
      if (!held || held.action.status !== "stopped") {
        return change(state, row.status);
      }
      return applyOutcome(
        state,
        tools,
        claim.id,
        row.status,
        await tools.recover(held.action.preview),
      );
    }),
  );
};

/**
 * The run did not report an outcome. The review may have committed first: look for it under the
 * action's run identity. If looking fails too, the claim stays for expiry recovery.
 */
const outcomeOf = async (
  access: Access,
  preview: Parameters<AssistantRuntimeCatalog["execute"]>[0],
  signal: AbortSignal,
) => {
  try {
    return await access.catalog(undefined, signal).execute(preview);
  } catch {
    try {
      return await access.catalog().recover(preview);
    } catch {
      return "unconfirmed" as const;
    }
  }
};

/** Drop a claim whose run is already calling the provider, so the next step asks with the same id. */
const releaseInProgress = async (access: Access, claim: string) => {
  for (;;) {
    const currentRow = await access.read();
    if (!currentRow) {
      return;
    }
    const released = await access.locked(currentRow, (state) => {
      const held = claimed(state, claim);
      if (held?.action.status === "approved") {
        delete held.action.executing;
      }
      return change(state, currentRow.status);
    });
    if (released || !(await access.consent())) {
      return;
    }
  }
};

/**
 * Run the next approved slow action: claim it under a short lock, run it with no lock and no
 * surrounding transaction, then apply its outcome under another. The conversation stays readable
 * and Stop works meanwhile; Stop aborts the provider request through `cancellation`, and another
 * worker leaves a live claim alone. An expired claim is reported as failed, never run again.
 */
export const executeSlow = async (access: Access, row: Stored, cancellation?: AbortSignal) => {
  const current = nextAction(conversationState.parse(row.state));
  if (!current) {
    return false;
  }
  if (current.action.executing) {
    return current.action.executing.until > Date.now()
      ? false
      : Boolean(
          await access.locked(row, (state, tools) => reconcileExpired(state, tools, row.status)),
        );
  }
  const claim = randomUUID();
  const work: { signal?: AbortSignal } = {};
  try {
    const held = await access.locked(row, (state) => {
      const next = nextAction(state);
      if (next?.action.status === "approved" && !next.action.executing) {
        next.action.executing = { id: claim, until: Date.now() + claimWindowMs };
        const request = beginModelRequest(row.id, claim);
        work.signal = cancellation ? AbortSignal.any([request, cancellation]) : request;
      }
      return change(state, "running");
    });
    if (!held || !work.signal) {
      return Boolean(held);
    }
    const receipt = await outcomeOf(access, current.action.preview, work.signal);
    if (receipt === "unconfirmed") {
      return false;
    }
    if (receipt?.result.status === "in_progress") {
      await releaseInProgress(access, claim);
      return false;
    }
    return await record(access, claim, current.action.preview.input.runId, receipt);
  } finally {
    endModelRequest(row.id, claim);
  }
};
