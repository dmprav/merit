import type { AssistantDecision } from "../../api/model";
import { pushGroups, recoverablePreview } from "../../domain/approval";
import { observationTool, readObservation } from "../../domain/observation";
import { noteRead, readGate, readLimitReceipt, readPreview } from "../../domain/scope";
import {
  clearFailure,
  newAction,
  recordAnswer,
  recordReceipt,
  type Action,
  type ConversationState,
} from "../../domain/state";
import {
  executionReceipt,
  type AssistantCatalog,
  type AssistantExecution,
  type AssistantPreview,
} from "../../domain/tools";
import { change, type AssistantRuntimeCatalog } from "./access";

const progress = (state: ConversationState, whenSettled: "running" | "stopped" = "running") => {
  const actions = state.groups.flatMap((group) => group.actions);
  if (actions.some((item) => ["approved", "reviewing", "delivering"].includes(item.status))) {
    return "running";
  }
  if (actions.some((item) => item.status === "waiting")) {
    return "awaiting_approval";
  }
  return whenSettled;
};

type PendingCall = ConversationState["deferred"][number];

type Tool = Awaited<ReturnType<AssistantCatalog["list"]>>[number];

const prepareCall = async (
  state: ConversationState,
  catalog: AssistantRuntimeCatalog,
  tools: Tool[],
  call: PendingCall,
  actions: Action[],
) => {
  if (call.name === observationTool.name) {
    recordReceipt(
      state,
      call.name,
      call.input,
      catalog.readObservation
        ? await catalog.readObservation(call.input)
        : readObservation(state.messages, call.input),
      call.id,
    );
    return;
  }
  const tool = tools.find((item) => item.name === call.name);
  if (!tool) {
    recordReceipt(
      state,
      call.name,
      call.input,
      { result: { status: "unavailable_tool" }, dependencies: [], citations: [] },
      call.id,
    );
    return;
  }
  if (!tool.write) {
    const gate = readGate(state, call.name, call.input);
    if (gate === "limit") {
      recordReceipt(state, call.name, call.input, readLimitReceipt(), call.id);
      return;
    }
    if (gate === "approve") {
      const preview = readPreview(call.name, call.input);
      actions.push(newAction(preview, call.id));
      recordReceipt(
        state,
        call.name,
        call.input,
        {
          result: {
            status: "ok",
            phase: "preview",
            approvalRequired: true,
            effects: preview.effects,
          },
          dependencies: [],
          citations: [],
        },
        call.id,
      );
      return;
    }
    const receipt = await catalog.read(call.name, call.input);
    noteRead(state, call.name, call.input, receipt.result);
    recordReceipt(state, call.name, call.input, receipt, call.id);
    return;
  }
  const proposal = await catalog.preview(call.name, call.input);
  if (proposal.preview) {
    actions.push(newAction(proposal.preview, call.id));
  }
  recordReceipt(
    state,
    call.name,
    call.input,
    {
      ...proposal,
      result: { ...proposal.result, phase: "preview", approvalRequired: Boolean(proposal.preview) },
    },
    call.id,
  );
};

const prerequisite = (state: ConversationState, pendingActions: Action[], id: string) => {
  if (pendingActions.some((action) => action.id === id)) {
    return "pending";
  }
  const action = state.groups
    .flatMap((group) => [...group.actions, ...(group.settled ?? [])])
    .find((item) => item.id === id);
  if (action?.status === "succeeded") {
    return "succeeded";
  }
  if (action && ["waiting", "approved", "reviewing", "delivering"].includes(action.status)) {
    return "pending";
  }
  if (action) {
    return "failed";
  }
  if (state.deferred.some((item) => item.id === id)) {
    return "pending";
  }
  const observation = state.messages.findLast((item) => item.role === "tool" && item.callId === id);
  return observation?.role === "tool" && observation.result.status === "ok"
    ? "succeeded"
    : "failed";
};

export const prepareDeferred = async (
  state: ConversationState,
  catalog: AssistantRuntimeCatalog,
) => {
  const tools = await catalog.list();
  const actions: Action[] = [];
  for (const call of state.deferred) {
    const outcomes = call.after.map((id) => prerequisite(state, actions, id));
    if (outcomes.includes("failed")) {
      state.partialFailure = true;
      recordReceipt(
        state,
        call.name,
        call.input,
        {
          result: { status: "blocked", prerequisites: call.after },
          dependencies: [],
          citations: [],
        },
        call.id,
      );
    } else if (outcomes.includes("pending")) {
      continue;
    } else {
      await prepareCall(state, catalog, tools, call, actions);
    }
    state.deferred = state.deferred.filter((item) => item.id !== call.id);
  }
  if (actions.length) {
    pushGroups(state, actions);
  }
  return change(state, progress(state));
};

const prepareBatch = async (
  state: ConversationState,
  catalog: AssistantRuntimeCatalog,
  calls: Extract<AssistantDecision, { kind: "calls" }>["calls"],
) => {
  if (state.partialFailure && calls.some((call) => call.name !== observationTool.name)) {
    state.error = "Summarize the saved outcomes. Only read_observation is available.";
    return change(state, "running");
  }
  const tools = state.partialFailure ? [] : await catalog.list();
  const ids = calls.map(() => crypto.randomUUID());
  const actions: Action[] = [];
  for (const [index, call] of calls.entries()) {
    const id = ids[index];
    if (!id) {
      throw new Error("Assistant call has no identity.");
    }
    const after = (call.dependsOn ?? []).map((parent) =>
      parent < index && parent >= 0 ? ids[parent] : undefined,
    );
    if (after.some((parent) => parent === undefined)) {
      recordReceipt(
        state,
        call.name,
        call.input,
        { result: { status: "invalid_dependency" }, citations: [], dependencies: [] },
        id,
      );
      continue;
    }
    const pending = {
      id,
      name: call.name,
      input: call.input,
      after: after.filter((parent) => parent !== undefined),
    };
    if (pending.after.length) {
      state.deferred.push(pending);
      recordReceipt(
        state,
        call.name,
        call.input,
        {
          result: { status: "deferred", prerequisites: pending.after },
          citations: [],
          dependencies: [],
        },
        id,
      );
    } else {
      await prepareCall(state, catalog, tools, pending, actions);
    }
  }
  if (actions.length) {
    pushGroups(state, actions);
  }
  return change(state, progress(state));
};

export const applyDecision = async (
  state: ConversationState,
  catalog: AssistantRuntimeCatalog,
  decision: AssistantDecision,
) => {
  const sent = state.modelAttempt?.sent;
  delete state.modelAttempt;
  clearFailure(state);
  if (decision.kind !== "calls") {
    if (
      recordAnswer(state, decision.text, { clarification: decision.kind === "clarification", sent })
    ) {
      return change(state, "completed");
    }
    state.error =
      "Cite the supplied evidence key for the version you observed. To cite a historical version, reopen its key with read_observation.";
    return change(state, "running");
  }
  return prepareBatch(state, catalog, decision.calls);
};

export const disposition = (
  state: ConversationState,
  group: ConversationState["groups"][number],
) => {
  if ([...group.actions, ...(group.settled ?? [])].some((item) => item.status === "failed")) {
    state.partialFailure = true;
  }
  const whenSettled = group.actions.some((item) => item.returnToStopped) ? "stopped" : "running";
  return change(state, progress(state, whenSettled));
};

export const nextAction = (state: ConversationState) => {
  // Accept independent approved actions before polling an outstanding review.
  for (const statuses of [["approved", "delivering"], ["reviewing"]]) {
    for (const group of state.groups) {
      const action = group.actions.find((item) => statuses.includes(item.status));
      if (action) {
        return { group, action };
      }
    }
  }
  return null;
};

const replaceStaleAction = async (
  state: ConversationState,
  action: Action,
  catalog: AssistantRuntimeCatalog,
  retry?: AssistantPreview,
) => {
  const { name, input } = action.preview;
  const fresh = await catalog.preview(name, retry?.input ?? input, "refresh");
  recordReceipt(state, name, input, fresh);
  if (!fresh.preview) {
    state.partialFailure = true;
    return;
  }
  const replacement = newAction(fresh.preview);
  state.groups.push({ id: crypto.randomUUID(), actions: [replacement] });
  for (const pending of state.deferred) {
    pending.after = pending.after.map((id) => (id === action.id ? replacement.id : id));
  }
};

/** Record what executing an approved action returned, and what that means for the rest of its group. */
export const applyReceipt = async (
  state: ConversationState,
  catalog: AssistantRuntimeCatalog,
  group: ConversationState["groups"][number],
  action: Action,
  receipt: AssistantExecution,
) => {
  const { name, input } = action.preview;
  if (receipt.kind === "reviewing") {
    // The accepted run and this action commit together. Only its terminal outcome is evidence.
    action.status = "reviewing";
    return disposition(state, group);
  }
  recordReceipt(state, name, input, {
    ...receipt,
    result: { ...receipt.result, phase: "execution" },
  });
  action.result = receipt.result;
  switch (receipt.kind) {
    case "stale":
      action.status = "stale";
      if (!action.returnToStopped) {
        await replaceStaleAction(state, action, catalog, receipt.retry);
      }
      break;
    case "stopped":
      action.status = "stopped";
      state.partialFailure = true;
      break;
    case "delivering":
      action.delivery = receipt.delivery;
      action.status = "delivering";
      break;
    case "completed":
      action.status = "succeeded";
      break;
    case "failed":
      action.status = "failed";
      action.retry = receipt.retry;
      break;
  }
  return disposition(state, group);
};

const approvedRead = async (
  state: ConversationState,
  catalog: AssistantRuntimeCatalog,
  name: string,
  input: Record<string, unknown>,
) => {
  if (readGate(state, name, input) === "limit") {
    return executionReceipt(readLimitReceipt());
  }
  const read = await catalog.read(name, input);
  noteRead(state, name, input, read.result);
  return executionReceipt(read);
};

export const executeNext = async (state: ConversationState, catalog: AssistantRuntimeCatalog) => {
  const next = nextAction(state);
  if (!next || next.action.status !== "approved") {
    throw new Error("No approved assistant action.");
  }
  const { name, input } = next.action.preview;
  const tools = await catalog.list();
  const tool = tools.find((item) => item.name === name);
  const receipt =
    tool && !tool.write
      ? await approvedRead(state, catalog, name, input)
      : await catalog.execute(next.action.preview);
  return applyReceipt(state, catalog, next.group, next.action, receipt);
};

export const failNext = (state: ConversationState) => {
  const next = nextAction(state);
  if (!next) {
    return change(state, "failed");
  }
  const { action, group } = next;
  action.status = "failed";
  action.result = { status: "failed" };
  recordReceipt(state, action.preview.name, action.preview.input, {
    result: { status: "failed", phase: "execution" },
    dependencies: [],
    citations: [],
  });
  if (!action.delivery) {
    action.retry = recoverablePreview(action.preview.name, action.preview);
  }
  return disposition(state, group);
};
