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

it("retries a failed delivery in a stopped chat without calling the model again", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    delivery: { kind: "invitation", assignmentId: "A", messageId: "only" },
  }));
  ctx.catalog.deliver
    .mockResolvedValueOnce("pending")
    .mockResolvedValueOnce("failed")
    .mockResolvedValue("sent");
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await ctx.turns.approve(...address, { previewId: group.id });
  await ctx.run();
  await ctx.turns.stop(...address);
  await ctx.turns.advance(...address);
  const action = (await ctx.open())?.groups[0]?.actions[0];
  assert.isDefined(action);
  expect(action.status).toBe("failed");
  const modelCalls = ctx.model.mock.calls.length;

  // Stop ended assistant work: the retry only resends the email.
  ctx.model.mockResolvedValue(calls("invite", "new person"));
  await ctx.turns.retry(...address, { previewId: group.id, actionId: action.id });
  await ctx.run();

  expect(ctx.model).toHaveBeenCalledTimes(modelCalls);
  expect((await ctx.open())?.groups).toHaveLength(1);
});
