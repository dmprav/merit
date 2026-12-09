import type { Actor } from "@merit/identity";

import type { ConversationPage, Evidence } from "../../api/conversation";
import type { AssistantModel } from "../../api/model";
import type {
  AssistantCheckpoint,
  CheckpointIntent,
  CheckpointSave,
  CheckpointView,
  StoredConversation as Stored,
} from "../../domain/checkpoint";
import { publicState, recordReceipt, type ConversationState } from "../../domain/state";
import type {
  AssistantRuntimeCatalog,
  LockedTurnOperation,
  LockedTurnUpdate,
} from "../../domain/turn-execution";

export type { StoredConversation as Stored } from "../../domain/checkpoint";
export type { AssistantRuntimeCatalog } from "../../domain/turn-execution";

type TurnStore = {
  create: (actor: Actor, workspace: string, initial: AssistantCheckpoint) => Promise<Stored>;
  list: (
    actor: Actor,
    workspace: string,
    page?: { after?: NonNullable<ConversationPage["next"]>; limit?: number },
  ) => Promise<ConversationPage>;
  resume: (actor: Actor, workspace: string) => Promise<string | null>;
  read: (
    actor: Actor,
    workspace: string,
    id: string,
    view?: CheckpointView,
  ) => Promise<Stored | null>;
  evidence: (
    actor: Actor,
    workspace: string,
    id: string,
    key: string,
  ) => Promise<{ status: "ready"; evidence: Evidence | null } | { status: "settle" }>;
  save: (
    actor: Actor,
    workspace: string,
    id: string,
    change: CheckpointSave,
  ) => Promise<Stored | null>;
  getConsent: (actor: Actor, workspace: string) => Promise<boolean>;
  hasCurrentModelAttempt: (
    actor: Actor,
    workspace: string,
    id: string,
    attemptId: string,
  ) => Promise<boolean>;
  runLocked: (
    actor: Actor,
    workspace: string,
    id: string,
    change: LockedTurnUpdate,
  ) => Promise<Stored | null>;
  remove: (
    actor: Actor,
    workspace: string,
    id: string,
    update: LockedTurnOperation,
  ) => Promise<boolean>;
  /** Release a slot even if the conversation disappeared after taking it. */
  finishAdmission: (actor: Actor, workspace: string, admissionId: string) => Promise<void>;
};

export type TurnDependencies = {
  store: TurnStore;
  catalog: (actor: Actor, workspace: string) => AssistantRuntimeCatalog;
  model: AssistantModel;
};

export class AssistantTurnConflict extends Error {
  constructor() {
    super("The conversation has changed. Reopen it to see the current work.");
  }
}

export const turnPending = (status: Stored["status"]) =>
  status === "running" || status === "awaiting_approval";

export const view = ({ state, ...row }: Stored) => ({
  ...row,
  ...publicState(state, !turnPending(row.status)),
});

export const change = (state: ConversationState, status: Stored["status"]) => ({ state, status });

/** Preserve saved and failed review outcomes when settling accepted runs under the owner's permissions. */
export const settleReviewActions = async (
  state: ConversationState,
  resolveOutcome: AssistantRuntimeCatalog["readReviewOutcome"],
) => {
  for (const action of state.groups.flatMap((group) => group.actions)) {
    if (action.status !== "reviewing") {
      continue;
    }
    const outcome = await resolveOutcome(action.preview);
    if (!outcome || outcome.kind === "pending") {
      throw new Error("Could not settle the stopped review.");
    }
    if (outcome.kind === "stopped") {
      action.status = "stopped";
      continue;
    }

    const { name, input } = action.preview;
    action.result = outcome.result;
    if (outcome.kind === "failed") {
      recordReceipt(
        state,
        name,
        input,
        { ...outcome, result: { ...outcome.result, phase: "execution" } },
        action.id,
      );
      action.status = "failed";
      action.retry = outcome.retry;
    } else {
      recordReceipt(state, name, input, outcome, action.id);
      action.status = "succeeded";
    }
  }
};

const hasReviewingAction = (state: ConversationState) =>
  state.groups.some((group) => group.actions.some((action) => action.status === "reviewing"));

/** A turn was refused before a provider call: the workspace budget, or a conversation already running. */
export class AssistantRateLimited extends Error {
  /** Why it was refused; a budget refusal carries when a full hourly or daily window frees. */
  readonly refusal: { reason: "conversation" } | { reason: "budget"; retryAt: string };
  constructor(...refusal: ["conversation"] | ["budget", retryAt: string]) {
    const [reason, retryAt] = refusal;
    super(
      reason === "budget"
        ? "This workspace has reached its Merit AI limit."
        : "A conversation is already running.",
    );
    this.refusal =
      retryAt === undefined ? { reason: "conversation" } : { reason: "budget", retryAt };
  }
}

export const observeStoppedReviews: LockedTurnOperation = async (
  { status, state },
  { catalog },
) => {
  if (status !== "stopped" || !hasReviewingAction(state)) {
    return null;
  }
  await settleReviewActions(state, (preview) => catalog.readReviewOutcome(preview));
  return change(state, "stopped");
};

const authorizedUpdate =
  (update: LockedTurnOperation): LockedTurnOperation =>
  async (current, turn) => {
    const { state } = current;
    if (current.status === "unavailable" || !(await turn.catalog.permits(state.dependencies))) {
      return change(state, "unavailable");
    }
    return update(current, turn);
  };

export const conversationAccess = (
  deps: TurnDependencies,
  actor: Actor,
  workspace: string,
  id: string,
  projection: CheckpointView = "public",
) => {
  const { store } = deps;

  const catalog = () => deps.catalog(actor, workspace);

  const readAuthorized = async () => {
    const row = await store.read(actor, workspace, id, projection);
    if (!row || row.status === "unavailable") {
      return null;
    }
    const state = row.state;
    if (await catalog().permits(state.dependencies)) {
      return row;
    }
    await store.save(actor, workspace, id, {
      revision: row.revision,
      checkpoint: change(state, "unavailable"),
      view: projection,
    });
    return null;
  };

  const locked = async (
    row: Stored | "latest",
    intent: CheckpointIntent,
    update: LockedTurnOperation,
  ) => {
    const revision = row === "latest" ? row : row.revision;
    const result = await store.runLocked(actor, workspace, id, {
      revision,
      update: authorizedUpdate(update),
      intent,
      view: projection,
    });
    return result?.status === "unavailable" ? null : result;
  };

  const remove = (stop: LockedTurnOperation) =>
    store.remove(actor, workspace, id, authorizedUpdate(stop));

  const read = async () => {
    const row = await readAuthorized();
    if (row?.status !== "stopped" || !hasReviewingAction(row.state)) {
      return row;
    }
    return locked("latest", "stop", observeStoppedReviews);
  };

  return {
    read,
    locked,
    remove,
    catalog,
    finishAdmission: (admissionId: string | undefined) =>
      admissionId ? store.finishAdmission(actor, workspace, admissionId) : undefined,
    hasCurrentModelAttempt: (attemptId: string) =>
      store.hasCurrentModelAttempt(actor, workspace, id, attemptId),
    consent: () => store.getConsent(actor, workspace),
  };
};

export type Access = ReturnType<typeof conversationAccess>;
