import { assert, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import type { Transaction } from "@merit/db";
import type { AssistantPreview, AssistantReceipt } from "@merit/mcp/assistant";
import { setErrorReporter } from "@merit/telemetry/errors";

import { observeProviderAttempt } from "../ai-provider-attempt.server";
import type { Stored, TurnDependencies } from "./access.server";
import { createOpenAiAssistantModel, type AssistantDecision } from "./openai.server";
import { conversationState, recordReceipt } from "./state";
import { AssistantTurnConflict, createAssistantTurns } from "./turns.server";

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
  let previousLock = Promise.resolve();
  const tx = {
    transaction: async <T>(work: (tx: Transaction) => Promise<T>) => work({} as Transaction),
  } as Transaction;
  const store: TurnDependencies["store"] = {
    hasCurrentModelAttempt: async (_actor, _slug, _id, attemptId) =>
      row?.status === "running" &&
      conversationState.parse(row.state).modelAttempt?.id === attemptId,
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
    execute: vi.fn<ReturnType<TurnDependencies["catalog"]>["execute"]>(async () => ok),
    reviewOutcome: vi.fn<ReturnType<TurnDependencies["catalog"]>["reviewOutcome"]>(
      async () => undefined,
    ),
    deliver: vi.fn<ReturnType<TurnDependencies["catalog"]>["deliver"]>(async () => "sent"),
    retryDelivery: vi.fn<ReturnType<TurnDependencies["catalog"]>["retryDelivery"]>(async () => {}),
  };
  const model = vi.fn<TurnDependencies["model"]>(async () => answer("Done."));
  const persistAttempt = vi.fn(async () => {});
  const create = vi.fn<TurnDependencies["catalog"]>(() => catalog);
  const admission: TurnDependencies["admission"] = {
    busy: async () => false,
    refusal: async () => null,
    admit: async () => ({ ok: true, id: "admission" }),
    finish: async () => {},
  };
  const turns = createAssistantTurns({
    store,
    model,
    catalog: create,
    admission,
    prepareAttempt: async (_db, organizationId, attemptId, conversationId, turnNumber) =>
      observeProviderAttempt(
        {
          organizationId,
          attemptId,
          conversationId,
          turnNumber,
          requestedModel: "merit-test",
          feature: "assistant",
        },
        persistAttempt,
      ),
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
    persistAttempt,
    store,
    run: () => turns.run(...address),
    open: () => turns.open(...address),
  };
};

const approve = async (ctx: Awaited<ReturnType<typeof fixture>>, previewId: string) => {
  const group = (await ctx.open())?.groups.find((item) => item.id === previewId);
  const actionIds =
    group?.actions.filter((item) => item.status === "waiting").map((item) => item.id) ?? [];
  return ctx.turns.approve(...address, { previewId, actionIds });
};

it.each(["stop", "remove"] as const)(
  "finishes %s while another writer advances every read revision",
  async (command) => {
    const ctx = await fixture();
    const read = ctx.store.read;
    let races = 0;
    vi.spyOn(ctx.store, "read").mockImplementation(async (...args) => {
      const row = await read(...args);
      if (row && races < 6) {
        races++;
        await ctx.store.save(...args, row.revision, { status: row.status, state: row.state });
      }
      return row;
    });
    const result = await ctx.turns[command](...address);
    expect(result).toEqual(
      command === "stop" ? expect.objectContaining({ status: "stopped" }) : true,
    );
    expect(races).toBeLessThan(6);
  },
);

it.each(["changed", "deleted", "unavailable", "revoked", "consent withdrawn"] as const)(
  "reports an approval revision conflict only for a still-authorized conversation (%s)",
  async (race) => {
    const ctx = await fixture();
    ctx.model.mockResolvedValueOnce(calls("invite", "reviewer"));
    await ctx.run();
    const group = (await ctx.open())?.groups[0];
    assert.isDefined(group);
    const lock = ctx.store.runLocked;
    vi.spyOn(ctx.store, "runLocked").mockImplementationOnce(async (...args) => {
      const row = await ctx.store.read(...address);
      assert.isNotNull(row);
      if (race === "deleted") {
        await ctx.store.remove(...address);
      } else {
        await ctx.store.save(...address, row.revision, {
          state: row.state,
          status: race === "unavailable" ? "unavailable" : row.status,
        });
        if (race === "revoked") {
          ctx.catalog.permits.mockResolvedValue(false);
        }
        if (race === "consent withdrawn") {
          vi.mocked(ctx.store.getConsent).mockResolvedValue(false);
        }
      }
      return lock(...args);
    });
    const decided = approve(ctx, group.id);
    if (race === "changed") {
      await expect(decided).rejects.toBeInstanceOf(AssistantTurnConflict);
    } else {
      expect(await decided).toBeNull();
    }
    expect(ctx.catalog.execute).not.toHaveBeenCalled();
  },
);

it("follows evidence across reads, repairs invalid citations and retains the versions behind the answer", async () => {
  const ctx = await fixture();
  const report = vi.fn();
  setErrorReporter(report);
  onTestFinished(() => setErrorReporter(null));
  ctx.catalog.read
    .mockResolvedValueOnce({ ...ok, result: { status: "ok", applicationId: "A" } })
    .mockResolvedValueOnce({
      ...ok,
      citations: [{ kind: "submission", recordId: "A", version: "3", label: "Report" }],
    });
  ctx.model
    .mockResolvedValueOnce(calls("find", "round"))
    .mockImplementationOnce(async (history) => {
      expect(history.at(-1)).toMatchObject({ role: "tool", result: { applicationId: "A" } });
      return calls("inspect", "A");
    })
    .mockResolvedValueOnce(answer("The report needs attention [E9]."))
    .mockResolvedValueOnce(answer("The report needs attention [E1]."));
  await ctx.run();
  expect(report).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      operation: "assistant.verifyAnswer",
      tags: { provider: "OpenAI", providerOutcome: "unverifiable_citation" },
    }),
  );
  expect(await ctx.open()).toMatchObject({
    status: "completed",
    messages: [
      { role: "user" },
      { role: "assistant", citations: [{ recordId: "A", version: "3", key: "E1" }] },
    ],
  });
});

it("continues independent invitations and retries only a failed email after reopening", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "first", "second", "third"));
  ctx.catalog.execute.mockImplementation(async (preview) => ({
    ...ok,
    delivery: {
      assignmentId: "assignment",
      kind: "invitation",
      messageId: String(preview.input.to),
    },
  }));
  ctx.catalog.deliver
    .mockResolvedValueOnce("sent")
    .mockResolvedValueOnce("failed")
    .mockResolvedValue("sent");
  await ctx.run();
  const preview = (await ctx.open())?.groups[0];
  assert.isDefined(preview);
  expect(preview.actions.map((action) => action.preview.effects)).toEqual([
    ["Email first"],
    ["Email second"],
    ["Email third"],
  ]);
  expect(ctx.catalog.execute).not.toHaveBeenCalled();
  await approve(ctx, preview.id);
  await ctx.run();
  const result = (await ctx.open())?.groups[0];
  expect(result?.actions.map((action) => action.status)).toEqual([
    "succeeded",
    "failed",
    "succeeded",
  ]);
  const second = result?.actions[1];
  assert.isDefined(second);
  await ctx.turns.retry(...address, { previewId: preview.id, actionId: second.id });
  await ctx.run();
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(3);
  expect(ctx.catalog.deliver.mock.calls.map(([ticket]) => ticket.messageId)).toEqual([
    "first",
    "second",
    "third",
    "second",
  ]);
  expect((await ctx.open())?.groups[0]?.actions.every((item) => item.status === "succeeded")).toBe(
    true,
  );
});

it("rejects an unknown preview without approving any action", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "reviewer"));
  await ctx.run();
  const pending = await ctx.open();
  expect(pending?.status).toBe("awaiting_approval");
  await expect(approve(ctx, "old")).rejects.toThrow(AssistantTurnConflict);
  expect(await ctx.open()).toEqual(pending);
  expect(ctx.catalog.execute).not.toHaveBeenCalled();
});

it("requires a fresh approval after a revision changes", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "reviewer"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  ctx.catalog.execute.mockResolvedValueOnce({ ...ok, result: { status: "stale" } });
  ctx.catalog.preview.mockImplementationOnce(async (name, input) => ({
    ...ok,
    preview: {
      ...proposal(name, input),
      targets: [{ kind: "reviewer", id: "reviewer", label: "Changed", version: "r2" }],
    },
  }));
  await approve(ctx, group.id);
  await ctx.run();
  expect(await ctx.open()).toMatchObject({
    status: "awaiting_approval",
    groups: [
      { actions: [{ status: "stale" }] },
      { actions: [{ status: "waiting", preview: { targets: [{ version: "r2" }] } }] },
    ],
  });
  await expect(approve(ctx, group.id)).rejects.toThrow(AssistantTurnConflict);
});

it("withholds the entire chat and pending approval after access to an uncited result is lost", async () => {
  const ctx = await fixture();
  ctx.model
    .mockResolvedValueOnce(calls("inspect", "note"))
    .mockResolvedValueOnce(calls("invite", "reviewer"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  ctx.catalog.permits.mockImplementation(
    async (deps) => !deps.some((dep) => dep.kind === "grants"),
  );
  expect(await approve(ctx, group.id)).toBeNull();
  expect(await ctx.turns.list(actor, "workspace")).toEqual([]);
  ctx.catalog.permits.mockResolvedValue(true);
  expect(await ctx.open()).toBeNull();
  expect(ctx.catalog.execute).not.toHaveBeenCalled();
});

it("waits for a worker with a live model lease without sending another request", async () => {
  const ctx = await fixture();

  let finish: (decision: AssistantDecision) => void = () => {};

  ctx.model.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = ctx.turns.advance(...address);
  try {
    await vi.waitFor(async () => {
      expect((await ctx.store.read(...address))?.state).toHaveProperty("modelAttempt");
    });
    const claimed = await ctx.open();
    expect(await ctx.turns.advance(...address)).toBe("waiting");
    expect(await ctx.open()).toEqual(claimed);
    expect(ctx.model).toHaveBeenCalledTimes(1);
  } finally {
    finish(answer("First reply."));
    await first;
  }
  expect((await ctx.open())?.messages.at(-1)).toMatchObject({ text: "First reply." });
});

it("applies a model reply after an unrelated save advanced the revision", async () => {
  const ctx = await fixture();

  let finish: (decision: AssistantDecision) => void = () => {};

  ctx.model.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = ctx.turns.advance(...address);
  await vi.waitFor(async () => {
    expect((await ctx.store.read(...address))?.state).toHaveProperty("modelAttempt");
  });
  // An old stopped action settling saves the conversation without touching the request.
  const held = await ctx.store.read(...address);
  assert.isNotNull(held);
  assert.isNotNull(
    await ctx.store.save(...address, held.revision, { status: held.status, state: held.state }),
  );
  finish(answer("Late reply."));
  expect(await first).toBe("progressed");
  expect(await ctx.open()).toMatchObject({
    status: "completed",
    messages: [{ role: "user" }, { role: "assistant", text: "Late reply." }],
  });
  expect((await ctx.store.read(...address))?.state).not.toHaveProperty("modelAttempt");
});

it("accepts a citation-free reply sent before a stopped review's receipt was recorded, and keeps the receipt", async () => {
  const ctx = await fixture();

  let finish: (decision: AssistantDecision) => void = () => {};

  ctx.model.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = ctx.turns.advance(...address);
  await vi.waitFor(async () => {
    expect((await ctx.store.read(...address))?.state).toHaveProperty("modelAttempt");
  });
  // While the model works, the outcome of an earlier stopped review is recorded in the turn.
  const held = await ctx.store.read(...address);
  assert.isNotNull(held);
  const state = conversationState.parse(held.state);
  recordReceipt(
    state,
    "run_ai_review",
    {},
    {
      result: { status: "ok", phase: "execution" },
      dependencies: [],
      citations: [{ kind: "ai_review", label: "AI review", recordId: "R", version: "1" }],
    },
  );
  assert.isNotNull(await ctx.store.save(...address, held.revision, { status: held.status, state }));

  finish(answer("Nothing needs attention."));
  expect(await first).toBe("progressed");
  expect(await ctx.open()).toMatchObject({ status: "completed", error: undefined });
  expect(
    conversationState.parse((await ctx.store.read(...address))?.state).messages.map((m) => m.role),
  ).toEqual(["user", "tool", "assistant"]);
});

it("stops the investigation after 24 model steps", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValue(calls("inspect", "reviewer"));
  for (let step = 0; step < 24; step++) {
    expect(await ctx.turns.advance(...address)).toBe("progressed");
  }
  await ctx.turns.advance(...address);
  expect(await ctx.open()).toMatchObject({
    status: "failed",
    error: "This turn reached its investigation limit. Ask a follow-up question to continue.",
  });
  expect(ctx.model).toHaveBeenCalledTimes(24);
});

it("retries immediately without spending a model step when listing tools fails before dispatch", async () => {
  const ctx = await fixture();
  vi.spyOn(ctx.catalog, "list").mockRejectedValueOnce(new Error("Catalog unavailable"));

  await expect(ctx.turns.advance(...address)).rejects.toThrow("Catalog unavailable");
  expect(ctx.model).not.toHaveBeenCalled();
  expect(ctx.persistAttempt).toHaveBeenCalledExactlyOnceWith({ outcome: "not_sent", elapsedMs: 0 });
  const row = await ctx.store.read(...address);
  expect(row).toMatchObject({ status: "running", state: { steps: 0 } });
  expect(row?.state).not.toHaveProperty("modelAttempt");

  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect(await ctx.open()).toMatchObject({ status: "completed" });
  expect(ctx.model).toHaveBeenCalledOnce();
});

it("saves an available answer when its worker is cancelled during accounting", async () => {
  const ctx = await fixture();
  const cancellation = new AbortController();
  ctx.persistAttempt.mockImplementationOnce(async () => cancellation.abort());

  expect(await ctx.turns.advance(...address, cancellation.signal)).toBe("progressed");
  expect(await ctx.open()).toMatchObject({ status: "completed" });
  expect(ctx.model).toHaveBeenCalledOnce();
});

it("records a failed model request and clears its lease", async () => {
  const ctx = await fixture();
  ctx.model.mockRejectedValueOnce(new Error("Provider request failed"));
  await ctx.run();
  expect(await ctx.open()).toMatchObject({
    status: "failed",
    error: "The assistant could not complete this step. Ask again to continue.",
  });
  expect((await ctx.store.read(...address))?.state).not.toHaveProperty("modelAttempt");
  expect(await ctx.turns.advance(...address)).toBe("finished");
  expect(ctx.model).toHaveBeenCalledTimes(1);
});

it("discards a model response arriving after Stop, and aborts the request when the activity is cancelled", async () => {
  const ctx = await fixture();

  let finish: (decision: AssistantDecision) => void = () => {};

  let announce = () => {};

  const started = new Promise<void>((resolve) => {
    announce = resolve;
  });
  ctx.model.mockImplementationOnce(() => {
    announce();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const cancellation = new AbortController();
  const running = ctx.turns.advance(...address, cancellation.signal);
  await started;
  await ctx.turns.stop(...address);
  // Activity cancellation also reaches the request before its next durable claim check.
  expect(ctx.model.mock.calls[0]?.[3]?.aborted).toBe(false);
  cancellation.abort();
  expect(ctx.model.mock.calls[0]?.[3]?.aborted).toBe(true);
  finish(calls("invite", "recipient"));
  await running;
  expect(await ctx.open()).toMatchObject({ status: "stopped", groups: [] });
  expect(ctx.catalog.preview).not.toHaveBeenCalled();
});

it("defers dependent calls and halts them when the prerequisite fails", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce({
    kind: "calls",
    calls: [
      { name: "invite", input: { to: "one" } },
      { name: "invite", input: { to: "dependent" }, dependsOn: [0] },
      { name: "invite", input: { to: "independent" } },
    ],
  });
  ctx.catalog.execute.mockRejectedValueOnce(new Error("rolled back"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  expect(group.actions.map((action) => action.preview.input.to)).toEqual(["one", "independent"]);
  await approve(ctx, group.id);
  await ctx.run();
  expect((await ctx.open())?.groups[0]?.actions.map((action) => action.status)).toEqual([
    "failed",
    "succeeded",
  ]);
  const final = ctx.model.mock.calls.at(-1);
  assert.isDefined(final);
  expect(final[0]).toContainEqual(
    expect.objectContaining({
      name: "invite",
      input: { to: "one" },
      result: { status: "failed", phase: "execution" },
    }),
  );
  expect(final[1].map((tool) => tool.name)).toEqual(["read_observation"]);
  expect(ctx.catalog.preview).toHaveBeenCalledTimes(2);
});

it("withholds model requests while provider consent is withdrawn", async () => {
  const ctx = await fixture();
  vi.mocked(ctx.store.getConsent).mockResolvedValue(false);
  await ctx.run();
  expect(ctx.model).not.toHaveBeenCalled();
});

it("prevents an approved action from executing after provider consent is withdrawn", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "reviewer"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  vi.mocked(ctx.store.getConsent).mockResolvedValue(false);
  await ctx.run();
  expect(ctx.catalog.execute).not.toHaveBeenCalled();
});

it("prevents an approved action from executing after its conversation is deleted", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "reviewer"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.turns.remove(...address);
  await ctx.run();
  expect(await ctx.open()).toBeNull();
  expect(ctx.catalog.execute).not.toHaveBeenCalled();
});

it("asks for missing information after inspecting records without inventing a claim", async () => {
  const ctx = await fixture();
  ctx.catalog.read.mockResolvedValueOnce({
    ...ok,
    citations: [{ kind: "submission", recordId: "A", version: "1", label: "Report" }],
  });
  ctx.model
    .mockResolvedValueOnce(calls("inspect", "A"))
    .mockResolvedValueOnce({ kind: "clarification", text: "Which committee meeting do you mean?" });
  await ctx.run();
  expect((await ctx.open())?.messages.at(-1)).toMatchObject({
    role: "assistant",
    text: "Which committee meeting do you mean?",
    citations: [],
  });
});

it("previews follow-on work after its own prerequisite succeeds despite an unrelated failure", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce({
    kind: "calls",
    calls: [
      { name: "invite", input: { to: "A" } },
      { name: "invite", input: { to: "B" } },
      { name: "invite", input: { to: "after A" }, dependsOn: [0] },
      { name: "invite", input: { to: "after B" }, dependsOn: [1] },
    ],
  });
  ctx.catalog.execute
    .mockResolvedValueOnce(ok)
    .mockResolvedValueOnce({ ...ok, result: { status: "invalid" } });
  await ctx.run();
  const first = (await ctx.open())?.groups[0];
  assert.isDefined(first);
  await approve(ctx, first.id);
  await ctx.run();
  const chat = await ctx.open();
  expect(chat?.status).toBe("awaiting_approval");
  const second = chat?.groups[1];
  assert.isDefined(second);
  expect(second.actions.map((item) => item.preview.input.to)).toEqual(["after A"]);
  expect(chat?.progress.some((item) => item.status === "blocked")).toBe(true);
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(2);
  await approve(ctx, second.id);
  await ctx.run();
  expect((await ctx.open())?.status).toBe("completed");
  expect(ctx.catalog.execute.mock.calls.map(([item]) => item.input.to)).toEqual([
    "A",
    "B",
    "after A",
  ]);
});

it.each(["failed", "declined"] as const)(
  "answers from independent deferred reads when another action is %s",
  async (outcome) => {
    const ctx = await fixture();
    ctx.model
      .mockResolvedValueOnce({
        kind: "calls",
        calls: [
          { name: "invite", input: { to: "A" } },
          { name: "invite", input: { to: "B" } },
          { name: "inspect", input: { to: "A" }, dependsOn: [0] },
          { name: "inspect", input: { to: "B" }, dependsOn: [1] },
        ],
      })
      .mockResolvedValueOnce(calls("invite", "A"))
      .mockResolvedValueOnce(answer("B's assessment is ready [E1]."));
    ctx.catalog.execute.mockResolvedValueOnce({
      ...ok,
      result: { status: outcome === "declined" ? "stale" : "invalid" },
    });
    ctx.catalog.read.mockResolvedValue({
      ...ok,
      citations: [{ kind: "assessment", recordId: "B", version: "1", label: "Assessment" }],
    });
    await ctx.run();
    const group = (await ctx.open())?.groups[0];
    assert.isDefined(group);
    await approve(ctx, group.id);
    await ctx.run();
    if (outcome === "declined") {
      const replacement = (await ctx.open())?.groups[1];
      assert.isDefined(replacement);
      await ctx.turns.decline(...address, { previewId: replacement.id });
      await ctx.run();
    }
    const chat = await ctx.open();
    expect(ctx.catalog.read.mock.calls).toEqual([["inspect", { to: "B" }]]);
    expect(chat?.progress).toContainEqual(
      expect.objectContaining({ name: "inspect", status: "blocked" }),
    );
    expect(chat?.status).toBe("completed");
    expect(chat?.messages.at(-1)).toMatchObject({ text: "B's assessment is ready [E1]." });
    expect(chat?.groups.flatMap(({ actions }) => actions.map(({ status }) => status))).toEqual(
      outcome === "failed" ? ["failed", "succeeded"] : ["stale", "succeeded", "declined"],
    );
    expect(ctx.catalog.execute).toHaveBeenCalledTimes(2);
  },
);

it("returns the saved observations for a citation until access to the chat is lost", async () => {
  const ctx = await fixture();
  const citations = [{ kind: "submission", recordId: "A", version: "2", label: "Report" }];
  ctx.catalog.read
    .mockResolvedValueOnce({ ...ok, result: { status: "ok", summary: "Original" }, citations })
    .mockResolvedValueOnce({
      ...ok,
      result: { status: "ok", title: "Submission details" },
      citations,
    });
  ctx.model
    .mockResolvedValueOnce(calls("find", "A"))
    .mockResolvedValueOnce(calls("inspect", "A"))
    .mockResolvedValueOnce(answer("Report [E1]."));
  await ctx.run();
  await ctx.open();
  expect(await ctx.turns.evidence(...address, "E1")).toMatchObject({
    citation: { recordId: "A", version: "2" },
    observations: [
      { name: "find", result: { summary: "Original" } },
      { name: "inspect", result: { title: "Submission details" } },
    ],
  });
  expect(await ctx.turns.evidence(...address, "E9")).toBeNull();
  ctx.catalog.permits.mockResolvedValue(false);
  expect(await ctx.turns.evidence(...address, "E1")).toBeNull();
});

it("discards an unavailable delivery ticket and requires approval for a new invitation", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "reviewer"));
  ctx.catalog.execute
    .mockResolvedValueOnce({
      ...ok,
      delivery: { kind: "invitation", assignmentId: "A", messageId: "superseded" },
    })
    .mockResolvedValueOnce({
      ...ok,
      delivery: { kind: "invitation", assignmentId: "A", messageId: "replacement" },
    });
  ctx.catalog.deliver.mockResolvedValueOnce("unavailable").mockResolvedValueOnce("sent");
  await ctx.run();
  const original = (await ctx.open())?.groups[0];
  assert.isDefined(original);
  await approve(ctx, original.id);
  await ctx.run();
  const failed = (await ctx.open())?.groups[0]?.actions[0];
  assert.isDefined(failed);
  expect(failed).toMatchObject({
    status: "failed",
    result: { delivery: "unavailable" },
    canRetry: false,
  });
  await expect(
    ctx.turns.retry(...address, { previewId: original.id, actionId: failed.id }),
  ).rejects.toThrow(AssistantTurnConflict);
  expect(ctx.catalog.retryDelivery).not.toHaveBeenCalled();

  await ctx.turns.start(...address, { message: "Invite the reviewer again." });
  ctx.model.mockResolvedValueOnce(calls("invite", "reviewer"));
  await ctx.run();
  const fresh = (await ctx.open())?.groups[1];
  assert.isDefined(fresh);
  expect(fresh.id).not.toBe(original.id);
  expect(fresh.actions[0]?.status).toBe("waiting");
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
  await approve(ctx, fresh.id);
  await ctx.run();
  expect((await ctx.open())?.groups[1]?.actions[0]).toMatchObject({
    status: "succeeded",
    result: { delivery: "sent" },
  });
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(2);
  expect(ctx.catalog.deliver.mock.calls.map(([ticket]) => ticket.messageId)).toEqual([
    "superseded",
    "replacement",
  ]);
});

it("keeps an invitation delivering while its message is pending and records the outcome once it settles", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    delivery: { assignmentId: "assignment", kind: "invitation", messageId: "only" },
  }));
  ctx.catalog.deliver
    .mockResolvedValueOnce("pending")
    .mockResolvedValueOnce("pending")
    .mockResolvedValue("failed");
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);

  // Each step only asks where the message stands; none waits for it or records an outcome.
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect(await ctx.turns.advance(...address)).toBe("waiting");
  expect(await ctx.turns.advance(...address)).toBe("waiting");
  expect((await ctx.open())?.groups[0]?.actions.map((item) => item.status)).toEqual(["delivering"]);

  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.groups[0]?.actions.map((item) => item.status)).toEqual(["failed"]);
  expect(ctx.catalog.deliver).toHaveBeenCalledTimes(3);
  // One message, one delivery path: the outcome was recorded once, with no second execution.
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it("records a delivery that settles after Stop, and does nothing else for the stopped chat", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "first", "second"));
  ctx.catalog.execute.mockImplementation(async (preview) => ({
    ...ok,
    delivery: { kind: "invitation", assignmentId: "A", messageId: String(preview.input.to) },
  }));
  ctx.catalog.deliver.mockResolvedValueOnce("pending").mockResolvedValue("sent");
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  expect((await ctx.open())?.groups[0]?.actions.map((item) => item.status)).toEqual([
    "delivering",
    "approved",
  ]);

  await ctx.turns.stop(...address);
  const stopped = await ctx.open();
  expect(stopped?.status).toBe("stopped");
  expect(stopped?.groups[0]?.actions.map((item) => item.status)).toEqual(["stopped", "stopped"]);

  expect(await ctx.turns.advance(...address)).toBe("progressed");
  const chat = await ctx.open();
  expect(chat?.status).toBe("stopped");
  expect(chat?.groups[0]?.actions.map((item) => item.status)).toEqual(["succeeded", "stopped"]);
  // Nothing more to settle: the stopped chat is finished, and no model or action ran.
  expect(await ctx.turns.advance(...address)).toBe("finished");
  expect(ctx.catalog.deliver).toHaveBeenCalledTimes(2);
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
  expect(ctx.model).toHaveBeenCalledTimes(1);
});

it("settles a delivery Stop left unconfirmed after a new turn starts, without resuming it or changing the new turn", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    delivery: { kind: "invitation", assignmentId: "A", messageId: "only" },
  }));
  ctx.catalog.deliver.mockResolvedValueOnce("pending").mockResolvedValue("failed");
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  await ctx.turns.stop(...address);
  await ctx.turns.start(...address, { message: "Anything else?" });
  expect((await ctx.open())?.status).toBe("running");

  expect(await ctx.turns.advance(...address)).toBe("progressed");
  const chat = await ctx.open();
  expect(chat?.status).toBe("running");
  expect(chat?.groups[0]?.actions[0]).toMatchObject({ status: "failed", canRetry: true });
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
  expect(ctx.model).toHaveBeenCalledTimes(1);
});

it("keeps settling an unconfirmed delivery after the new turn completes", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only")).mockResolvedValueOnce(answer("Done."));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    delivery: { kind: "invitation", assignmentId: "A", messageId: "only" },
  }));
  ctx.catalog.deliver.mockResolvedValue("pending");
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  await ctx.turns.stop(...address);
  await ctx.turns.start(...address, { message: "Anything else?" });
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.status).toBe("completed");
  // The conversation is done, but the email is not accounted for: it waits instead of finishing.
  expect(await ctx.turns.advance(...address)).toBe("waiting");
  ctx.catalog.deliver.mockResolvedValue("sent");
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  const chat = await ctx.open();
  expect(chat?.status).toBe("completed");
  expect(chat?.groups[0]?.actions[0]?.status).toBe("succeeded");
  expect(await ctx.turns.advance(...address)).toBe("finished");
});

it("advances the new turn from the saved chat when settling a stopped delivery only saved a read error", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only")).mockResolvedValueOnce(answer("Done."));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    delivery: { kind: "invitation", assignmentId: "A", messageId: "only" },
  }));
  ctx.catalog.deliver.mockResolvedValueOnce("pending").mockRejectedValue(new Error("down"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  await ctx.turns.stop(...address);
  await ctx.turns.start(...address, { message: "Anything else?" });

  // The failed read writes its count, and the same step still runs the new turn.
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.status).toBe("completed");
  expect(ctx.model).toHaveBeenCalledTimes(2);
});

it("records a failed delivery after Stop so the invitation can be retried from the chat", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    delivery: { kind: "invitation", assignmentId: "A", messageId: "only" },
  }));
  ctx.catalog.deliver.mockResolvedValueOnce("pending").mockResolvedValue("failed");
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  await ctx.turns.stop(...address);
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  const action = (await ctx.open())?.groups[0]?.actions[0];
  expect(action).toMatchObject({ status: "failed", canRetry: true });
});

/** A stopped chat whose invitation failed, ready to retry; the retried message answers `retried`. */
const stoppedWithFailedInvitation = async (retried: "sent" | "pending" | "failed") => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    delivery: { kind: "invitation", assignmentId: "A", messageId: "only" },
  }));
  ctx.catalog.deliver
    .mockResolvedValueOnce("pending")
    .mockResolvedValueOnce("failed")
    .mockResolvedValue(retried);
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  await ctx.turns.stop(...address);
  await ctx.turns.advance(...address);
  const action = (await ctx.open())?.groups[0]?.actions[0];
  assert.isDefined(action);
  expect(action.status).toBe("failed");
  await ctx.turns.retry(...address, { previewId: group.id, actionId: action.id });
  return { ctx, group, action };
};

it("retries a failed delivery in a stopped chat without calling the model again", async () => {
  const { ctx, group, action } = await stoppedWithFailedInvitation("sent");
  const modelCalls = ctx.model.mock.calls.length;
  ctx.model.mockResolvedValue(calls("invite", "new person"));
  // Stop ended assistant work: the retry only resends the email, and cannot be repeated meanwhile.
  expect((await ctx.open())?.status).toBe("stopped");
  await expect(
    ctx.turns.retry(...address, { previewId: group.id, actionId: action.id }),
  ).rejects.toBeInstanceOf(AssistantTurnConflict);
  await ctx.run();
  await ctx.turns.advance(...address);

  expect(ctx.model).toHaveBeenCalledTimes(modelCalls);
  const chat = await ctx.open();
  expect(chat?.status).toBe("stopped");
  expect(chat?.groups).toHaveLength(1);
  expect(chat?.groups[0]?.actions[0]?.status).toBe("succeeded");
});

it("records a retried delivery in a stopped chat as failed again, keeping the chat stopped", async () => {
  const { ctx } = await stoppedWithFailedInvitation("failed");
  const modelCalls = ctx.model.mock.calls.length;
  await ctx.turns.advance(...address);
  expect(ctx.model).toHaveBeenCalledTimes(modelCalls);
  expect(await ctx.open()).toMatchObject({
    status: "stopped",
    groups: [{ actions: [{ status: "failed", canRetry: true }] }],
  });
});

it("runs a new turn without waiting for a retried delivery in a stopped chat", async () => {
  const { ctx } = await stoppedWithFailedInvitation("pending");
  const modelCalls = ctx.model.mock.calls.length;
  ctx.model.mockResolvedValueOnce(answer("Anything else is ready."));
  await ctx.turns.start(...address, { message: "Anything else?" });

  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect(ctx.model).toHaveBeenCalledTimes(modelCalls + 1);
  const tools = ctx.model.mock.calls.at(-1)?.[1].map((tool) => tool.name);
  expect(tools).toContain("invite");
  const chat = await ctx.open();
  expect(chat?.status).toBe("completed");
  expect(chat?.groups).toHaveLength(1);
  expect(chat?.groups[0]?.actions[0]?.status).toBe("stopped");
});

it("records a retried delivery that fails after a new turn started without taking that turn's tools", async () => {
  const { ctx, group, action } = await stoppedWithFailedInvitation("failed");
  ctx.model.mockResolvedValueOnce(answer("Anything else is ready."));
  await ctx.turns.start(...address, { message: "Anything else?" });

  // The failure is recorded, and the same step still runs the new turn with its tools.
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  const tools = ctx.model.mock.calls.at(-1)?.[1].map((tool) => tool.name);
  expect(tools).toContain("invite");
  expect(ctx.model.mock.calls.at(-1)?.[2]).toBeUndefined();
  const stored = await ctx.store.read(...address);
  expect(stored?.state).toMatchObject({ partialFailure: false });
  const chat = await ctx.open();
  expect(chat?.groups).toHaveLength(1);
  expect(chat?.groups[0]).toMatchObject({
    id: group.id,
    actions: [{ id: action.id, status: "failed", canRetry: true }],
  });
});

it("records a failed delivery when its message cannot be read repeatedly, without writing while it waits", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    delivery: { kind: "invitation", assignmentId: "A", messageId: "only" },
  }));
  ctx.catalog.deliver.mockResolvedValueOnce("pending").mockRejectedValue(new Error("down"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  for (let attempt = 0; attempt < 9; attempt++) {
    expect(await ctx.turns.advance(...address)).toBe("waiting");
  }
  expect((await ctx.open())?.groups[0]?.actions[0]?.status).toBe("delivering");
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.groups[0]?.actions[0]).toMatchObject({
    status: "failed",
    canRetry: true,
  });
});

it("counts only consecutive read errors toward giving up on a delivery", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    delivery: { kind: "invitation", assignmentId: "A", messageId: "only" },
  }));
  ctx.catalog.deliver.mockResolvedValueOnce("pending").mockRejectedValue(new Error("down"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  for (let attempt = 0; attempt < 9; attempt++) {
    expect(await ctx.turns.advance(...address)).toBe("waiting");
  }

  // The pending answer clears the nine errors before an overlapping read fails.
  let rejectRead: (error: Error) => void = () => {};

  const slowRead = new Promise<never>((_resolve, reject) => {
    rejectRead = reject;
  });
  ctx.catalog.deliver
    .mockReset()
    .mockReturnValueOnce(slowRead)
    .mockResolvedValueOnce("pending")
    .mockRejectedValue(new Error("down"));
  const lateError = ctx.turns.advance(...address);
  await vi.waitFor(() => expect(ctx.catalog.deliver).toHaveBeenCalledOnce());
  expect(await ctx.turns.advance(...address)).toBe("waiting");
  rejectRead(new Error("late error"));
  expect(await lateError).toBe("waiting");
  // Concurrent read failures must each contribute to the new count.
  expect(await Promise.all([ctx.turns.advance(...address), ctx.turns.advance(...address)])).toEqual(
    ["waiting", "waiting"],
  );
  for (let attempt = 3; attempt < 9; attempt++) {
    expect(await ctx.turns.advance(...address)).toBe("waiting");
  }
  expect((await ctx.open())?.groups[0]?.actions[0]?.status).toBe("delivering");
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.groups[0]?.actions[0]?.status).toBe("failed");
});

it("does not write the chat while a delivery is still pending", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    delivery: { kind: "invitation", assignmentId: "A", messageId: "only" },
  }));
  ctx.catalog.deliver.mockResolvedValue("pending");
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  const before = await ctx.open();
  expect(before?.revision).toBeTypeOf("number");
  expect(await ctx.turns.advance(...address)).toBe("waiting");
  expect(await ctx.turns.advance(...address)).toBe("waiting");
  expect((await ctx.open())?.revision).toBe(before?.revision);
});

it("pages a large saved private draft through provider calls and cites the original observation", async () => {
  const ctx = await fixture();
  const conclusion = "The matching grant was withdrawn.";
  ctx.catalog.read.mockResolvedValueOnce({
    ...ok,
    result: {
      status: "ok",
      draft: { reasoning: "a".repeat(4250) + conclusion + "b".repeat(35000) },
    },
    citations: [{ kind: "observation", recordId: "assignment", label: "Review", version: "v3" }],
  });

  const toolCall = (name: string, input: Record<string, unknown>) =>
    Response.json({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            content: null,
            tool_calls: [
              { type: "function", function: { name, arguments: JSON.stringify({ input }) } },
            ],
          },
        },
      ],
    });

  const lastResult = (request?: RequestInit) => {
    assert(typeof request?.body === "string");
    expect(Buffer.byteLength(request.body)).toBeLessThan(32 * 1024);
    const body = z
      .object({
        messages: z.array(z.object({ content: z.string().nullable() })),
        tools: z.array(z.object({ function: z.object({ name: z.string() }) })),
      })
      .parse(JSON.parse(request.body));
    expect(body.tools.map((tool) => tool.function.name)).toContain("read_observation");
    const content = body.messages.at(-1)?.content;
    assert(typeof content === "string");
    return z
      .object({
        result: z.object({
          observation: z.number(),
          text: z.string().optional(),
          nextCursor: z.number().nullable().optional(),
        }),
        evidence: z.array(z.string()),
      })
      .parse(JSON.parse(content));
  };

  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected provider request"))
    .mockResolvedValueOnce(toolCall("get_reviewer_assignment", { assignmentId: "assignment" }))
    .mockImplementationOnce(async (_url, request) => {
      const { result } = lastResult(request);
      return toolCall("read_observation", {
        observation: result.observation,
        section: "result",
        cursor: 0,
      });
    })
    .mockImplementationOnce(async (_url, request) => {
      const { result } = lastResult(request);
      expect(result.text).toContain("reasoning");
      expect(result.text).not.toContain(conclusion);
      return toolCall("read_observation", {
        observation: result.observation,
        section: "result",
        cursor: result.nextCursor,
      });
    })
    .mockImplementationOnce(async (_url, request) => {
      const { result, evidence } = lastResult(request);
      expect(result.text).toContain(conclusion);
      return Response.json({
        choices: [
          { finish_reason: "stop", message: { content: conclusion + " [" + evidence[0] + "]" } },
        ],
      });
    });
  try {
    ctx.model.mockImplementation(
      createOpenAiAssistantModel({ apiKey: "test-only", model: "merit-test" }),
    );
    await ctx.run();
    expect(await ctx.open()).toMatchObject({
      status: "completed",
      messages: [{ role: "user" }, { text: conclusion + " [E1]", citations: [{ version: "v3" }] }],
    });
    expect(ctx.catalog.read).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
  }
});

it("rechecks access before using a saved observation for the next model request", async () => {
  const ctx = await fixture();
  ctx.model
    .mockResolvedValueOnce(calls("inspect", "assignment"))
    .mockImplementationOnce(async () => {
      ctx.catalog.permits.mockImplementation(
        async (deps) => !deps.some((dep) => dep.kind === "grants"),
      );
      return {
        kind: "calls",
        calls: [
          { name: "read_observation", input: { observation: 1, section: "result", cursor: 0 } },
        ],
      };
    });
  await ctx.run();
  expect(ctx.model).toHaveBeenCalledTimes(2);
  expect(await ctx.open()).toBeNull();
  expect(await ctx.store.read(...address)).toMatchObject({
    status: "unavailable",
    state: { messages: [{ role: "user" }, { role: "tool", name: "inspect" }] },
  });
});

const acceptedRunId = "5807d735-0678-4628-a204-b686fa725839";

const acceptedReview = async () => {
  const ctx = await fixture();
  ctx.catalog.preview.mockImplementationOnce(async (name, input) => ({
    ...ok,
    preview: proposal(name, { ...input, runId: acceptedRunId }),
  }));
  ctx.model.mockResolvedValueOnce(calls("run_ai_review", "application"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  ctx.catalog.execute.mockResolvedValueOnce({
    ...ok,
    result: { status: "ok", run: { runId: acceptedRunId, state: "queued" } },
  });
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.groups[0]?.actions[0]?.status).toBe("reviewing");
  return { ...ctx, group };
};

it("accepts once and waits on the exact run across worker steps without holding the chat lock", async () => {
  const ctx = await acceptedReview();
  let saved = false;
  ctx.catalog.reviewOutcome.mockImplementation(async (preview) => {
    expect(ctx.locks.open).toBe(0);
    expect(preview).toMatchObject({ name: "run_ai_review", input: { runId: acceptedRunId } });
    return saved ? ok : { ...ok, result: { status: "pending" } };
  });
  expect(await ctx.turns.advance(...address)).toBe("waiting");
  saved = true;
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.groups[0]?.actions[0]?.status).toBe("succeeded");
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it.each([
  ["ok", "succeeded"],
  ["cancelled", "stopped"],
])("records %s atomically when Stop races a review", async (outcome, actionStatus) => {
  const ctx = await acceptedReview();
  ctx.catalog.reviewOutcome.mockResolvedValueOnce({ ...ok, result: { status: outcome } });
  expect(await ctx.turns.stop(...address)).toMatchObject({
    status: "stopped",
    groups: [{ actions: [{ status: actionStatus, canRetry: false }] }],
  });
  expect(ctx.catalog.reviewOutcome).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: "run_ai_review" }),
    true,
  );
  expect(await ctx.turns.advance(...address)).toBe("finished");
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it("preserves a reviewing action when cancellation cannot confirm the run, then records its saved outcome", async () => {
  const ctx = await acceptedReview();
  ctx.catalog.reviewOutcome.mockResolvedValueOnce(undefined);
  await expect(ctx.turns.stop(...address)).rejects.toThrow("Could not settle the stopped review");
  expect(await ctx.open()).toMatchObject({
    status: "running",
    groups: [{ actions: [{ status: "reviewing", canRetry: false }] }],
  });
  ctx.catalog.reviewOutcome.mockResolvedValueOnce(ok);
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.groups[0]?.actions[0]?.status).toBe("succeeded");
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it("requires fresh approval and a fresh identity after an interrupted provider attempt", async () => {
  const ctx = await acceptedReview();
  ctx.catalog.reviewOutcome.mockResolvedValueOnce({ ...ok, result: { status: "unconfirmed" } });
  await ctx.run();
  const action = (await ctx.open())?.groups[0]?.actions[0];
  assert(action);
  expect(action).toMatchObject({ status: "failed", canRetry: true });
  const retried = await ctx.turns.retry(...address, {
    previewId: ctx.group.id,
    actionId: action.id,
  });
  expect(retried?.status).toBe("awaiting_approval");
  const replacement = retried?.groups.at(-1)?.actions[0]?.preview;
  expect(replacement?.name).toBe("run_ai_review");
  expect(z.uuid().parse(replacement?.input.runId)).not.toBe(acceptedRunId);
  expect(ctx.catalog.preview).toHaveBeenLastCalledWith("run_ai_review", replacement?.input, true);
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it("retains an accepted run when reading its status fails and recovers the saved result on the next step", async () => {
  const ctx = await acceptedReview();
  ctx.catalog.reviewOutcome.mockRejectedValueOnce(new Error("Database unavailable"));
  await expect(ctx.turns.advance(...address)).rejects.toThrow("Database unavailable");
  ctx.catalog.reviewOutcome.mockResolvedValueOnce(ok);
  await ctx.run();
  expect((await ctx.open())?.groups[0]?.actions[0]?.status).toBe("succeeded");
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it("observes a review cancelled from another interface as stopped without offering a retry", async () => {
  const ctx = await acceptedReview();
  ctx.catalog.reviewOutcome.mockResolvedValueOnce({ ...ok, result: { status: "cancelled" } });
  await ctx.run();
  expect((await ctx.open())?.groups[0]?.actions[0]).toMatchObject({
    status: "stopped",
    canRetry: false,
    result: { status: "cancelled" },
  });
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it("approves only the named actions and declines the rest of the group", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "first", "second"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  const [kept, dropped] = group.actions;
  assert.isDefined(kept);
  assert.isDefined(dropped);
  await ctx.turns.approve(...address, { previewId: group.id, actionIds: [kept.id] });
  await ctx.run();
  const saved = (await ctx.open())?.groups[0];
  expect(saved?.actions.map((action) => action.status)).toEqual(["succeeded", "declined"]);
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it("keeps a delete out of the group that invites a reviewer", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce({
    kind: "calls",
    calls: [
      { name: "invite", input: { to: "ada" } },
      { name: "delete_application", input: { applicationId: "app" } },
    ],
  });
  await ctx.run();
  const groups = (await ctx.open())?.groups ?? [];
  expect(groups.map((group) => group.actions.map((action) => action.preview.name))).toEqual([
    ["invite"],
    ["delete_application"],
  ]);
  const invite = groups[0];
  assert.isDefined(invite);
  await approve(ctx, invite.id);
  await ctx.run();
  const saved = await ctx.open();
  expect(saved?.groups[0]?.actions[0]?.status).toBe("succeeded");
  expect(saved?.groups[1]?.actions[0]?.status).toBe("waiting");
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it("holds a record read the person did not name until they approve that action", async () => {
  const ctx = await fixture();
  const applicationId = "abcdefgh1234";
  ctx.model.mockResolvedValueOnce({
    kind: "calls",
    calls: [{ name: "get_application", input: { applicationId } }],
  });
  await ctx.run();
  expect(ctx.catalog.read).not.toHaveBeenCalled();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  expect(group.actions[0]?.preview.effects[0]).toContain(applicationId);
  ctx.model.mockResolvedValueOnce(answer("Done."));
  await approve(ctx, group.id);
  await ctx.run();
  expect(ctx.catalog.read).toHaveBeenCalledWith("get_application", { applicationId });
  expect((await ctx.open())?.status).toBe("completed");
});

it("does not offer retry when an approved record read fails", async () => {
  const ctx = await fixture();
  const applicationId = "abcdefgh1234";
  ctx.model.mockResolvedValueOnce({
    kind: "calls",
    calls: [{ name: "get_application", input: { applicationId } }],
  });
  await ctx.run();
  ctx.catalog.read.mockResolvedValueOnce({
    result: { status: "unavailable" },
    dependencies: [],
    citations: [],
  });
  ctx.model.mockResolvedValueOnce(answer("Done."));
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  expect((await ctx.open())?.groups[0]?.actions[0]).toMatchObject({
    status: "failed",
    canRetry: false,
  });
});
