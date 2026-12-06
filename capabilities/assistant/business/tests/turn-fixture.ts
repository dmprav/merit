import { vi } from "vite-plus/test";

import type { ProviderAttempt } from "@merit/organizations/domain/provider-attempt";

import type { AssistantDecision } from "../src/api/model";
import { savedEvidence, turnCount } from "../src/domain/state";
import type { AssistantPreview, AssistantReceipt } from "../src/domain/tools";
import type { LockedTurn } from "../src/domain/turn-execution";
import type { Stored, TurnDependencies } from "../src/server/commands/access";
import { createAssistantTurns } from "../src/server/commands/turns";

const actor = { userId: "manager" };
export const address = [actor, "workspace", "chat"] as const;
export const ok: AssistantReceipt = {
  result: { status: "ok" },
  dependencies: [{ kind: "grants" }],
  citations: [],
};

export const proposal = (name: string, input: Record<string, unknown>): AssistantPreview => ({
  name,
  input,
  targets: [{ kind: "reviewer", id: String(input.to), label: String(input.to), version: "r1" }],
  effects: [`Email ${String(input.to)}`],
});

export const calls = (name: string, ...recipients: string[]): AssistantDecision => ({
  kind: "calls",
  calls: recipients.map((to) => ({ name, input: { to } })),
});

export const answer = (text: string): AssistantDecision => ({ kind: "answer", text });

type PrepareAttempt = (
  organizationId: string,
  attemptId: string,
  conversationId: string,
  turnNumber: number,
) => Promise<ProviderAttempt>;

export const fixture = async (prepareAttempt?: PrepareAttempt) => {
  let row: Stored | null = null;
  // How many conversation locks are open: a slow tool must run while this is zero.
  const locks = { open: 0 };
  let previousLock = Promise.resolve();
  const finishAdmission = vi.fn<TurnDependencies["store"]["finishAdmission"]>(async () => {});
  const admission: LockedTurn["admission"] = {
    busy: async () => false,
    refusal: async () => null,
    admit: async () => ({ ok: true, id: "admission" }),
  };
  const store: TurnDependencies["store"] = {
    hasCurrentModelAttempt: async (_actor, _slug, _id, attemptId) =>
      row?.status === "running" && row.state.modelAttempt?.id === attemptId,
    getConsent: vi.fn(async () => true),
    finishAdmission,
    create: async (_, workspaceSlug, initial) => {
      row = {
        id: "chat",
        workspaceSlug,
        revision: 0,
        createdAt: "",
        updatedAt: "",
        ...initial,
      };
      return row;
    },
    evidence: async (_actor, _slug, _id, key) => {
      if (!row || row.status === "unavailable") {
        return { status: "ready", evidence: null };
      }
      if (!(await catalog.permits(row.state.dependencies))) {
        row = { ...row, status: "unavailable", revision: row.revision + 1 };
        return { status: "ready", evidence: null };
      }
      if (
        row.status === "stopped" &&
        row.state.groups.some((group) =>
          group.actions.some((action) => action.status === "reviewing"),
        )
      ) {
        return { status: "settle" };
      }
      return { status: "ready", evidence: savedEvidence(row.state, key) };
    },
    resume: async () => row?.id ?? null,
    list: async () => ({
      entries:
        row && row.status !== "unavailable"
          ? [
              {
                id: row.id,
                status: row.status,
                revision: row.revision,
                updatedAt: row.updatedAt,
                lastInteractionAt: row.state.lastInteractionAt ?? null,
                title: row.state.messages.find((item) => item.role === "user")?.text ?? null,
              },
            ]
          : [],
      next: null,
    }),
    read: async () => structuredClone(row),
    remove: async (user, slug, id, beforeDelete) => {
      if (!row) {
        return false;
      }
      await store.runLocked(user, slug, id, {
        revision: "latest",
        update: beforeDelete,
        intent: "stop",
        view: "full",
      });
      row = null;
      return true;
    },
    save: async (_actor, _slug, _id, { revision, checkpoint }) => {
      if (!row || row.revision !== revision) {
        return null;
      }
      row = { ...row, ...structuredClone(checkpoint), revision: revision + 1 };
      return structuredClone(row);
    },
    runLocked: async (user, slug, id, { revision, update, intent }) => {
      const previous = previousLock;

      let release = () => {};

      previousLock = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      locks.open++;
      try {
        if (
          !row ||
          row.status === "unavailable" ||
          (revision !== "latest" && row.revision !== revision) ||
          (intent !== "stop" && !(await store.getConsent(user, slug)))
        ) {
          return null;
        }
        const current = structuredClone(row);
        const turns = turnCount(current.state);
        const checkpoint = await update(current, {
          catalog,
          admission,
          prepareAttempt: async (attemptId) => prepareAttempt?.("workspace", attemptId, id, turns),
        });
        return checkpoint
          ? await store.save(user, slug, id, { revision: current.revision, checkpoint })
          : current;
      } finally {
        locks.open--;
        release();
      }
    },
  };
  const catalog = {
    list: async () =>
      [
        "find",
        "inspect",
        "invite",
        "run_ai_review",
        "get_reviewer_assignment",
        "get_application",
        "delete_application",
      ].map((name) => ({
        name,
        description: name,
        inputSchema: {},
        write: name === "invite" || name === "run_ai_review" || name === "delete_application",
      })),
    permits: vi.fn<ReturnType<TurnDependencies["catalog"]>["permits"]>(async () => true),
    read: vi.fn<ReturnType<TurnDependencies["catalog"]>["read"]>(async () => ok),
    preview: vi.fn<ReturnType<TurnDependencies["catalog"]>["preview"]>(async (name, input) => ({
      ...ok,
      preview: proposal(name, input),
    })),
    execute: vi.fn<ReturnType<TurnDependencies["catalog"]>["execute"]>(async () => ({
      ...ok,
      kind: "completed",
    })),
    readReviewOutcome: vi.fn<ReturnType<TurnDependencies["catalog"]>["readReviewOutcome"]>(
      async () => undefined,
    ),
    cancelReviewOutcome: vi.fn<ReturnType<TurnDependencies["catalog"]>["cancelReviewOutcome"]>(
      async () => undefined,
    ),
    deliver: vi.fn<ReturnType<TurnDependencies["catalog"]>["deliver"]>(async () => "sent"),
    retryDelivery: vi.fn<ReturnType<TurnDependencies["catalog"]>["retryDelivery"]>(
      async () => true,
    ),
  };
  const model = vi.fn<TurnDependencies["model"]>(async () => answer("Done."));
  const create = vi.fn<TurnDependencies["catalog"]>(() => catalog);
  const turns = createAssistantTurns({
    store,
    model,
    catalog: create,
  });
  await turns.create(actor, "workspace");
  await turns.start(...address, {
    message: "What needs attention?",
    page: "/workspace/applications",
  });
  return {
    turns,
    catalog,
    create,
    locks,
    model,
    store,
    finishAdmission,
    run: () => turns.run(...address),
    open: () => turns.open(...address),
  };
};
