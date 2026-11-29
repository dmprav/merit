import { assert, expect, it, vi } from "vite-plus/test";

import type { Transaction } from "@merit/db";
import type { AssistantPreview, AssistantReceipt } from "@merit/mcp/assistant";

import type { Stored, TurnDependencies } from "./access.server";
import type { AssistantDecision } from "./openai.server";
import { createAssistantTurns } from "./turns.server";

const actor = { userId: "manager" };
const address = [actor, "workspace", "chat"] as const;
const ok: AssistantReceipt = {
  result: { status: "ok" },
  dependencies: [{ kind: "grants" }],
  citations: [],
};

const proposal = (name: string, input: Record<string, unknown>): AssistantPreview => ({
  name,
  input,
  targets: [{ kind: "reviewer", id: String(input.to), label: String(input.to), version: "r1" }],
  effects: [`Email ${String(input.to)}`],
});

const calls = (name: string, ...recipients: string[]): AssistantDecision => ({
  kind: "calls",
  calls: recipients.map((to) => ({ name, input: { to } })),
});

const answer = (text: string): AssistantDecision => ({ kind: "answer", text });

const fixture = async () => {
  let row: Stored | null = null;
  // How many conversation locks are open: a slow tool must run while this is zero.
  const locks = { open: 0 };
  const tx = {
    transaction: async <T>(work: (tx: Transaction) => Promise<T>) => work({} as Transaction),
  } as Transaction;
  const store: TurnDependencies["store"] = {
    getConsent: vi.fn(async () => true),
    create: async (_, workspaceSlug, initial) => {
      row = {
        id: "chat",
        workspaceSlug,
        revision: 0,
        status: "idle",
        state: {},
        createdAt: "",
        updatedAt: "",
        ...initial,
      };
      return row;
    },
    list: async () => (row ? [structuredClone(row)] : []),
    read: async () => structuredClone(row),
    remove: async () => {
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
    runLocked: async (user, slug, id, revision, operation) => {
      if (!row || row.revision !== revision || !(await store.getConsent(user, slug))) {
        return null;
      }
      locks.open++;
      try {
        return await store.save(
          user,
          slug,
          id,
          revision,
          await operation(tx, structuredClone(row)),
        );
      } finally {
        locks.open--;
      }
    },
  };
  const catalog = {
    list: async () =>
      ["find", "inspect", "invite", "run_ai_review", "get_reviewer_assignment"].map((name) => ({
        name,
        description: name,
        inputSchema: {},
        write: name === "invite" || name === "run_ai_review",
      })),
    permits: vi.fn<ReturnType<TurnDependencies["catalog"]>["permits"]>(async () => true),
    read: vi.fn<ReturnType<TurnDependencies["catalog"]>["read"]>(async () => ok),
    preview: vi.fn<ReturnType<TurnDependencies["catalog"]>["preview"]>(async (name, input) => ({
      ...ok,
      preview: proposal(name, input),
    })),
    execute: vi.fn<ReturnType<TurnDependencies["catalog"]>["execute"]>(async () => ok),
    recover: vi.fn<ReturnType<TurnDependencies["catalog"]>["recover"]>(async () => undefined),
    deliver: vi.fn<ReturnType<TurnDependencies["catalog"]>["deliver"]>(async () => "sent"),
    retryDelivery: vi.fn<ReturnType<TurnDependencies["catalog"]>["retryDelivery"]>(async () => {}),
  };
  const model = vi.fn<TurnDependencies["model"]>(async () => answer("Done."));
  const create = vi.fn<TurnDependencies["catalog"]>(() => catalog);
  const turns = createAssistantTurns({ store, model, catalog: create });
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
    run: () => turns.run(...address),
    open: () => turns.open(...address),
  };
};

it("keeps investigating after a stale preview is approved again and succeeds", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "reviewer"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  ctx.catalog.execute.mockResolvedValueOnce({ ...ok, result: { status: "stale" } });
  await ctx.turns.approve(...address, { previewId: group.id });
  await ctx.run();
  const fresh = (await ctx.open())?.groups[1];
  assert.isDefined(fresh);

  // The replacement preview succeeds, so nothing failed and the turn keeps its tools.
  ctx.model.mockResolvedValueOnce(calls("inspect", "next")).mockResolvedValue(answer("Done."));
  await ctx.turns.approve(...address, { previewId: fresh.id });
  await ctx.run();

  expect((await ctx.open())?.groups[1]?.actions[0]?.status).toBe("succeeded");
  expect(ctx.catalog.read).toHaveBeenCalledWith("inspect", { to: "next" });
});
