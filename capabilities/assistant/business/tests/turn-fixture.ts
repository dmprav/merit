import { vi } from "vite-plus/test";

import type { Transaction } from "@merit/db";

import type { AssistantDecision } from "../src/api/model";
import { initialState, savedEvidence } from "../src/domain/state";
import type { AssistantPreview, AssistantReceipt } from "../src/domain/tools";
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

export const fixture = async (prepareAttempt?: TurnDependencies["prepareAttempt"]) => {
  let row: Stored | null = null;
  // How many conversation locks are open: a slow tool must run while this is zero.
  const locks = { open: 0 };
  let previousLock = Promise.resolve();
  const tx = {
    transaction: async <T>(work: (tx: Transaction) => Promise<T>) => work({} as Transaction),
  } as Transaction;
  const store: TurnDependencies["store"] = {
    hasCurrentModelAttempt: async (_actor, _slug, _id, attemptId) =>
      row?.status === "running" && row.state.modelAttempt?.id === attemptId,
    getConsent: vi.fn(async () => true),
    inWorkspace: async (_actor, _slug, operation) => operation(tx),
    create: async (_, workspaceSlug, initial) => {
      row = {
        id: "chat",
        workspaceSlug,
        revision: 0,
        status: "idle",
        state: initialState(),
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
      if (!row || (typeof beforeDelete === "number" && row.revision !== beforeDelete)) {
        return false;
      }
      if (typeof beforeDelete === "function") {
        await store.runLocked(user, slug, id, "latest", beforeDelete, "stop");
      }
      row = null;
      return true;
    },
    save: async (_actor, _slug, _id, revision, checkpoint) => {
      if (!row || row.revision !== revision) {
        return null;
      }
      row = { ...row, ...structuredClone(checkpoint), revision: revision + 1 };
      return structuredClone(row);
    },
    runLocked: async (user, slug, id, revision, operation, intent) => {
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
        const checkpoint = await operation(tx, current, "workspace");
        return checkpoint
          ? await store.save(user, slug, id, current.revision, checkpoint)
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
    reviewOutcome: vi.fn<ReturnType<TurnDependencies["catalog"]>["reviewOutcome"]>(
      async () => undefined,
    ),
    deliver: vi.fn<ReturnType<TurnDependencies["catalog"]>["deliver"]>(async () => "sent"),
    retryDelivery: vi.fn<ReturnType<TurnDependencies["catalog"]>["retryDelivery"]>(async () => {}),
  };
  const model = vi.fn<TurnDependencies["model"]>(async () => answer("Done."));
  const create = vi.fn<TurnDependencies["catalog"]>(() => catalog);
  const admission: TurnDependencies["admission"] = {
    busy: async () => false,
    refusal: async () => null,
    admit: async () => ({ ok: true, id: "admission" }),
    finish: vi.fn(async () => {}),
  };
  const turns = createAssistantTurns({
    store,
    model,
    catalog: create,
    admission,
    prepareAttempt,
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
    admission,
    run: () => turns.run(...address),
    open: () => turns.open(...address),
  };
};
