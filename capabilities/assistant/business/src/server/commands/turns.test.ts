import { assert, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { ProviderSpendLimitError } from "@merit/organizations/domain/provider-attempt";
import { setErrorReporter } from "@merit/telemetry/errors";

import { address, answer, calls, fixture, ok, proposal } from "../../../tests/turn-fixture";
import type { AssistantDecision } from "../../api/model";
import { conversationState, initialState, recordReceipt } from "../../domain/state";
import { prepareDeferred } from "./dispatch";
import { AssistantTurnConflict } from "./turns";

const approve = async (ctx: Awaited<ReturnType<typeof fixture>>, previewId: string) => {
  const group = (await ctx.open())?.groups.find((item) => item.id === previewId);
  const actionIds =
    group?.actions.filter((item) => item.status === "waiting").map((item) => item.id) ?? [];
  return ctx.turns.approve(...address, { previewId, actionIds });
};

const holdModelReply = (ctx: Awaited<ReturnType<typeof fixture>>) => {
  let finish!: (decision: AssistantDecision) => void;
  const reply = new Promise<AssistantDecision>((resolve) => {
    finish = resolve;
  });
  ctx.model.mockReturnValueOnce(reply);
  return finish;
};

it("lists the running conversation with its first message as the title", async () => {
  const ctx = await fixture();
  const list = await ctx.turns.list(address[0], address[1]);
  const lastInteractionAt = list.entries[0]?.lastInteractionAt;
  expect(lastInteractionAt).toMatch(/^\d{4}-/);
  expect(list).toEqual({
    entries: [
      {
        id: "chat",
        status: "running",
        title: "What needs attention?",
        revision: 1,
        updatedAt: "",
        lastInteractionAt,
      },
    ],
    next: null,
  });
});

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
        const [actor, workspace, id, projection] = args;
        await ctx.store.save(actor, workspace, id, {
          revision: row.revision,
          checkpoint: { status: row.status, state: row.state },
          view: projection,
        });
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
        await ctx.store.remove(...address, async () => null);
      } else {
        await ctx.store.save(...address, {
          revision: row.revision,
          checkpoint: {
            state: row.state,
            status: race === "unavailable" ? "unavailable" : row.status,
          },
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
    .mockImplementationOnce(async ({ messages }) => {
      expect(messages.at(-1)).toMatchObject({ role: "tool", result: { applicationId: "A" } });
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
    kind: "delivering",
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

it.each([
  [
    "unknown preview",
    (_previewId: string, actionId: string) => ({
      previewId: "old",
      actionIds: [actionId],
    }),
  ],
  ["unknown action", (previewId: string) => ({ previewId, actionIds: ["missing"] })],
  ["empty selection", (previewId: string) => ({ previewId, actionIds: [] })],
  [
    "duplicate action",
    (previewId: string, actionId: string) => ({
      previewId,
      actionIds: [actionId, actionId],
    }),
  ],
] as const)(
  "rejects an approval with %s without changing the conversation",
  async (_, approval) => {
    const ctx = await fixture();
    ctx.model.mockResolvedValueOnce(calls("invite", "first", "second"));
    await ctx.run();
    const pending = await ctx.open();
    expect(pending?.status).toBe("awaiting_approval");
    const group = pending?.groups[0];
    const action = group?.actions[0];
    assert.isDefined(group);
    assert.isDefined(action);

    await expect(ctx.turns.approve(...address, approval(group.id, action.id))).rejects.toThrow(
      AssistantTurnConflict,
    );
    expect(await ctx.open()).toEqual(pending);
    expect(ctx.catalog.execute).not.toHaveBeenCalled();
  },
);

it("requires a fresh approval after a revision changes and keeps the turn's tools", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce({
    kind: "calls",
    calls: [
      { name: "invite", input: { to: "reviewer" } },
      { name: "invite", input: { to: "follow-on" }, dependsOn: [0] },
      { name: "invite", input: { to: "independent" } },
    ],
  });
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  ctx.catalog.execute.mockResolvedValueOnce({ ...ok, kind: "stale", result: { status: "stale" } });
  ctx.catalog.preview.mockImplementationOnce(async (name, input) => ({
    ...ok,
    preview: {
      ...proposal(name, input),
      targets: [{ kind: "reviewer", id: "reviewer", label: "Changed", version: "r2" }],
    },
  }));
  await approve(ctx, group.id);
  await ctx.run();
  const waiting = await ctx.open();
  expect(waiting).toMatchObject({
    status: "awaiting_approval",
    groups: [
      { actions: [{ status: "stale" }, { status: "succeeded" }] },
      { actions: [{ status: "waiting", preview: { targets: [{ version: "r2" }] } }] },
    ],
  });
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(2);
  await expect(approve(ctx, group.id)).rejects.toThrow(AssistantTurnConflict);

  const replacement = waiting?.groups[1];
  assert.isDefined(replacement);
  await approve(ctx, replacement.id);
  await ctx.run();

  const followOn = (await ctx.open())?.groups[2];
  assert.isDefined(followOn);
  expect(followOn.actions).toMatchObject([
    { status: "waiting", preview: { input: { to: "follow-on" } } },
  ]);
  ctx.model.mockResolvedValueOnce(calls("inspect", "next"));
  await approve(ctx, followOn.id);
  await ctx.run();

  const finished = await ctx.open();
  expect(finished?.status).toBe("completed");
  expect(finished?.progress).not.toContainEqual(expect.objectContaining({ status: "blocked" }));
  expect(ctx.catalog.execute.mock.calls.map(([item]) => item.input.to)).toEqual([
    "reviewer",
    "independent",
    "reviewer",
    "follow-on",
  ]);
  expect(ctx.catalog.read).toHaveBeenCalledExactlyOnceWith("inspect", { to: "next" });
});

it("restricts the turn to summarizing when a stale preview has no replacement", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "reviewer"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  ctx.catalog.execute.mockResolvedValueOnce({ ...ok, kind: "stale", result: { status: "stale" } });
  ctx.catalog.preview.mockResolvedValueOnce({ ...ok, result: { status: "unavailable" } });

  await approve(ctx, group.id);
  await ctx.run();

  expect(await ctx.open()).toMatchObject({
    status: "completed",
    groups: [{ actions: [{ status: "stale" }] }],
  });
  expect(ctx.model.mock.calls.at(-1)?.[0].tools.map(({ name }) => name)).toEqual([
    "read_observation",
  ]);
});

it("withholds the entire chat and pending approval after access to an uncited result is lost", async () => {
  const ctx = await fixture();
  ctx.model
    .mockResolvedValueOnce(calls("inspect", "note"))
    .mockResolvedValueOnce(calls("invite", "reviewer"));
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  const action = group.actions[0];
  assert.isDefined(action);
  ctx.catalog.permits.mockImplementation(
    async (deps) => !deps.some((dep) => dep.kind === "grants"),
  );
  expect(
    await ctx.turns.approve(...address, { previewId: group.id, actionIds: [action.id] }),
  ).toBeNull();
  expect(await ctx.store.read(...address)).toMatchObject({ status: "unavailable" });
  expect(await ctx.turns.list(address[0], address[1])).toEqual({ entries: [], next: null });
  ctx.catalog.permits.mockResolvedValue(true);
  expect(await ctx.open()).toBeNull();
  expect(ctx.catalog.execute).not.toHaveBeenCalled();
});

it("waits for a worker with a live model lease without sending another request", async () => {
  const ctx = await fixture();

  const finish = holdModelReply(ctx);
  const first = ctx.turns.advance(...address);
  try {
    await vi.waitFor(() => expect(ctx.model).toHaveBeenCalledOnce());
    expect((await ctx.store.read(...address))?.state).toHaveProperty("modelAttempt");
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

  const finish = holdModelReply(ctx);
  const first = ctx.turns.advance(...address);
  try {
    await vi.waitFor(() => expect(ctx.model).toHaveBeenCalledOnce());
    // An old stopped action settling saves the conversation without touching the request.
    const held = await ctx.store.read(...address);
    assert.isNotNull(held);
    assert.isNotNull(
      await ctx.store.save(...address, {
        revision: held.revision,
        checkpoint: { status: held.status, state: held.state },
      }),
    );
  } finally {
    finish(answer("Late reply."));
    await first;
  }
  expect(await first).toBe("progressed");
  expect(await ctx.open()).toMatchObject({
    status: "completed",
    messages: [{ role: "user" }, { role: "assistant", text: "Late reply." }],
  });
  expect((await ctx.store.read(...address))?.state).not.toHaveProperty("modelAttempt");
});

it("accepts a citation-free reply sent before a stopped review's receipt was recorded, and keeps the receipt", async () => {
  const ctx = await fixture();

  const finish = holdModelReply(ctx);
  const first = ctx.turns.advance(...address);
  try {
    await vi.waitFor(() => expect(ctx.model).toHaveBeenCalledOnce());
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
    assert.isNotNull(
      await ctx.store.save(...address, {
        revision: held.revision,
        checkpoint: { status: held.status, state },
      }),
    );
  } finally {
    finish(answer("Nothing needs attention."));
    await first;
  }
  expect(await first).toBe("progressed");
  expect(await ctx.open()).toMatchObject({ status: "completed", error: undefined });
  expect((await ctx.store.read(...address))?.state.messages).toMatchObject([
    { role: "user" },
    {
      role: "tool",
      name: "run_ai_review",
      result: { status: "ok", phase: "execution" },
      citations: [{ kind: "ai_review", recordId: "R", version: "1", key: "E1" }],
    },
    { role: "assistant", text: "Nothing needs attention.", citations: [] },
  ]);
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
  expect(ctx.model.mock.calls[0]?.[0].signal?.aborted).toBe(false);
  cancellation.abort();
  expect(ctx.model.mock.calls[0]?.[0].signal?.aborted).toBe(true);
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
  const final = ctx.model.mock.calls.at(-1)?.[0];
  assert.isDefined(final);
  expect(final.messages).toContainEqual(
    expect.objectContaining({
      name: "invite",
      input: { to: "one" },
      result: { status: "failed", phase: "execution" },
    }),
  );
  expect(final.tools.map((tool) => tool.name)).toEqual(["read_observation"]);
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
    .mockResolvedValueOnce({ ...ok, kind: "completed" })
    .mockResolvedValueOnce({ ...ok, kind: "failed", result: { status: "invalid" } });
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
      kind: outcome === "declined" ? "stale" : "failed",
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
      kind: "delivering",
      delivery: { kind: "invitation", assignmentId: "A", messageId: "superseded" },
    })
    .mockResolvedValueOnce({
      ...ok,
      kind: "delivering",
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
    kind: "delivering",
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
    kind: "delivering",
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
    kind: "delivering",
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
  expect(chat?.groups[0]?.actions[0]).toMatchObject({ status: "failed", canRetry: false });
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
  expect(ctx.model).toHaveBeenCalledTimes(1);
  ctx.model.mockResolvedValueOnce(calls("invite", "second"));
  await ctx.run();
  const waiting = await ctx.open();
  expect(waiting?.status).toBe("awaiting_approval");
  expect(waiting?.groups[0]?.actions[0]?.canRetry).toBe(false);
});

it("retries a delivery Stop left unconfirmed after the new turn completes without calling the model", async () => {
  const ctx = await fixture();
  const delivery = { kind: "invitation", assignmentId: "A", messageId: "only" } as const;
  ctx.model.mockResolvedValueOnce(calls("invite", "only")).mockResolvedValueOnce(answer("Done."));
  ctx.catalog.execute.mockResolvedValue({ ...ok, kind: "delivering", delivery });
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
  ctx.catalog.deliver.mockResolvedValue("failed");
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  const action = (await ctx.open())?.groups[0]?.actions[0];
  assert.isDefined(action);
  expect(action).toMatchObject({ status: "failed", canRetry: true });

  await expect(
    ctx.turns.retry(...address, { previewId: group.id, actionId: action.id }),
  ).resolves.toMatchObject({ status: "completed", pendingDelivery: true });
  expect(ctx.catalog.retryDelivery).toHaveBeenCalledExactlyOnceWith(delivery);
  ctx.catalog.deliver.mockResolvedValue("sent");
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  const chat = await ctx.open();
  expect(chat?.status).toBe("completed");
  expect(chat?.groups[0]?.actions[0]).toMatchObject({
    status: "succeeded",
    result: { delivery: "sent" },
  });
  expect(await ctx.turns.advance(...address)).toBe("finished");
  expect(ctx.model).toHaveBeenCalledTimes(2);
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

const completedWithFailedInvitation = async () => {
  const ctx = await fixture();
  const delivery = { kind: "invitation", assignmentId: "A", messageId: "only" } as const;
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockResolvedValue({ ...ok, kind: "delivering", delivery });
  ctx.catalog.deliver.mockResolvedValue("failed");
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  await approve(ctx, group.id);
  await ctx.run();
  const before = await ctx.open();
  expect(before?.status).toBe("completed");
  const action = before?.groups[0]?.actions[0];
  assert.isDefined(action);
  expect(action).toMatchObject({ status: "failed", canRetry: true });
  return { ctx, before, delivery, target: { previewId: group.id, actionId: action.id } };
};

it.each(["latest", "earlier"])(
  "retries a failed email from the %s completed turn without calling the model",
  async (turn) => {
    const { ctx, delivery, target } = await completedWithFailedInvitation();
    if (turn === "earlier") {
      ctx.model.mockResolvedValueOnce(answer("Nothing else is due."));
      await ctx.turns.start(...address, { message: "Anything else?" });
      await ctx.run();
    }
    const before = await ctx.open();
    expect(before?.status).toBe("completed");
    const modelCalls = ctx.model.mock.calls.length;
    ctx.model.mockResolvedValueOnce(calls("invite", "someone else"));
    ctx.catalog.deliver.mockResolvedValue("sent");

    const retried = await ctx.turns.retry(...address, target);
    await ctx.run();

    expect(ctx.model).toHaveBeenCalledTimes(modelCalls);
    expect(retried).toMatchObject({ status: "completed", pendingDelivery: true });
    expect(ctx.catalog.retryDelivery).toHaveBeenCalledExactlyOnceWith(delivery);
    expect(ctx.catalog.deliver.mock.calls).toEqual([[delivery], [delivery]]);
    expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
    const chat = await ctx.open();
    expect(chat).toMatchObject({
      status: "completed",
      messages: before?.messages,
      groups: [{ actions: [{ status: "succeeded", result: { delivery: "sent" } }] }],
    });
    expect(chat?.progress.at(-1)).toMatchObject({ name: "invite", status: "succeeded" });
    expect(chat).not.toHaveProperty("pendingDelivery");
  },
);

it("rejects a delivery retry that Reviews refused to reset and leaves the conversation as it was", async () => {
  const { ctx, before, delivery, target } = await completedWithFailedInvitation();
  const modelCalls = ctx.model.mock.calls.length;

  ctx.catalog.retryDelivery.mockResolvedValue(false);
  await expect(ctx.turns.retry(...address, target)).rejects.toBeInstanceOf(AssistantTurnConflict);

  expect(ctx.catalog.retryDelivery).toHaveBeenCalledExactlyOnceWith(delivery);
  expect(await ctx.open()).toEqual(before);
  await ctx.run();
  expect(ctx.model).toHaveBeenCalledTimes(modelCalls);
});

it("advances the new turn from the saved chat when settling a stopped delivery only saved a read error", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only")).mockResolvedValueOnce(answer("Done."));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    kind: "delivering",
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

  const attempt = (await ctx.store.read(...address))?.state.groups[0]?.actions[0]?.deliveryAttempt;
  assert.isDefined(attempt);
  // The failed read writes its count, and the same step still runs the new turn.
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.status).toBe("completed");
  expect((await ctx.store.read(...address))?.state.groups[0]?.actions[0]).toMatchObject({
    status: "stopped",
    deliveryAttempt: { id: attempt.id, errors: 1 },
  });
  expect(ctx.model).toHaveBeenCalledTimes(2);
});

it("records a failed delivery after Stop so the invitation can be retried from the chat", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    kind: "delivering",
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
    kind: "delivering",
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

const stoppedWithFailedWrite = async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "reviewer"));
  ctx.catalog.execute.mockResolvedValueOnce({
    ...ok,
    kind: "failed",
    result: { status: "invalid" },
    retry: proposal("invite", { to: "reviewer" }),
  });
  await ctx.run();
  const group = (await ctx.open())?.groups[0];
  assert(group);
  await approve(ctx, group.id);
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  await ctx.turns.stop(...address);
  const chat = await ctx.open();
  expect(chat?.status).toBe("stopped");
  const failed = chat?.groups[0]?.actions[0];
  assert(failed);
  expect(failed).toMatchObject({ status: "failed", canRetry: true });
  return { ctx, target: { previewId: group.id, actionId: failed.id } };
};

it("retries a stopped write independently of an earlier committed delivery", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "failed write", "pending email"));
  ctx.catalog.execute
    .mockResolvedValueOnce({
      ...ok,
      kind: "failed",
      result: { status: "invalid" },
      retry: proposal("invite", { to: "failed write" }),
    })
    .mockResolvedValueOnce({
      ...ok,
      kind: "delivering",
      delivery: { kind: "invitation", assignmentId: "A", messageId: "earlier" },
    });
  ctx.catalog.deliver.mockResolvedValue("pending");
  await ctx.run();
  const original = (await ctx.open())?.groups[0];
  const failed = original?.actions[0];
  assert(original && failed);
  await approve(ctx, original.id);
  await ctx.run();
  expect(await ctx.open()).toMatchObject({
    status: "running",
    groups: [{ actions: [{ status: "failed" }, { status: "delivering" }] }],
  });
  expect(await ctx.turns.stop(...address)).toMatchObject({
    status: "stopped",
    pendingDelivery: true,
    groups: [{ actions: [{ status: "failed" }, { status: "stopped" }] }],
  });

  const retried = await ctx.turns.retry(...address, {
    previewId: original.id,
    actionId: failed.id,
  });
  expect(retried?.status).toBe("awaiting_approval");
  const fresh = retried?.groups[1];
  assert(fresh);
  expect(fresh.id).not.toBe(original.id);
  expect(fresh.actions).toMatchObject([{ status: "waiting" }]);
  expect(fresh.actions[0]?.id).not.toBe(failed.id);
  expect(ctx.catalog.preview).toHaveBeenLastCalledWith("invite", { to: "failed write" }, "retry");
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(2);
  await approve(ctx, fresh.id);
  await ctx.run();
  expect(await ctx.open()).toMatchObject({
    status: "stopped",
    pendingDelivery: true,
    groups: [
      { actions: [{ status: "failed", canRetry: false }, { status: "stopped" }] },
      { actions: [{ status: "succeeded", result: { status: "ok" } }] },
    ],
  });
  await expect(approve(ctx, fresh.id)).rejects.toThrow(AssistantTurnConflict);

  ctx.catalog.deliver.mockResolvedValue("sent");
  await ctx.run();
  const settled = await ctx.open();
  expect(settled).toMatchObject({
    status: "stopped",
    groups: [
      { actions: [{ status: "failed" }, { status: "succeeded", result: { delivery: "sent" } }] },
      { actions: [{ status: "succeeded" }] },
    ],
  });
  expect(settled).not.toHaveProperty("pendingDelivery");
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(3);
  expect(ctx.model).toHaveBeenCalledTimes(1);

  ctx.model.mockResolvedValueOnce(answer("Anything else is ready."));
  await ctx.turns.start(...address, { message: "Anything else?" });
  await ctx.run();
  expect(ctx.model).toHaveBeenCalledTimes(2);
  const tools = ctx.model.mock.calls.at(-1)?.[0].tools.map((tool) => tool.name);
  expect(tools).toContain("invite");
  const chat = await ctx.open();
  expect(chat?.status).toBe("completed");
  expect(chat?.messages.slice(-2)).toMatchObject([
    { role: "user", text: "Anything else?" },
    { role: "assistant", text: "Anything else is ready." },
  ]);
});

it("returns a stopped chat to stopped when the retried write is declined", async () => {
  const { ctx, target } = await stoppedWithFailedWrite();
  const retried = await ctx.turns.retry(...address, target);
  const fresh = retried?.groups[1];
  assert(fresh);

  await expect(ctx.turns.decline(...address, { previewId: fresh.id })).resolves.toMatchObject({
    status: "stopped",
    groups: [{ actions: [{ status: "failed" }] }, { actions: [{ status: "declined" }] }],
  });
  await ctx.run();
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
  expect(ctx.model).toHaveBeenCalledTimes(1);
});

it("records a stale stopped retry without making a replacement proposal", async () => {
  const { ctx, target } = await stoppedWithFailedWrite();
  const retried = await ctx.turns.retry(...address, target);
  const fresh = retried?.groups[1];
  assert(fresh);
  ctx.catalog.execute.mockResolvedValueOnce({ ...ok, kind: "stale", result: { status: "stale" } });

  await approve(ctx, fresh.id);
  await ctx.run();

  expect(await ctx.open()).toMatchObject({
    status: "stopped",
    groups: [
      { actions: [{ status: "failed" }] },
      { actions: [{ status: "stale", result: { status: "stale" } }] },
    ],
  });
  expect(ctx.catalog.preview).toHaveBeenCalledTimes(2);
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(2);
  expect(ctx.model).toHaveBeenCalledTimes(1);
});

it("preserves the current turn when retrying delivery from an earlier stopped write", async () => {
  const { ctx, target } = await stoppedWithFailedWrite();
  const retried = await ctx.turns.retry(...address, target);
  const fresh = retried?.groups[1];
  const action = fresh?.actions[0];
  assert(fresh && action);
  await approve(ctx, fresh.id);
  ctx.catalog.execute.mockResolvedValueOnce({
    ...ok,
    kind: "delivering",
    delivery: { kind: "invitation", assignmentId: "A", messageId: "only" },
  });
  ctx.catalog.deliver.mockResolvedValueOnce("failed");
  await ctx.run();
  expect(await ctx.open()).toMatchObject({
    status: "stopped",
    groups: [
      { actions: [{ status: "failed" }] },
      { actions: [{ status: "failed", canRetry: true }] },
    ],
  });

  ctx.model.mockResolvedValueOnce(answer("Anything else is ready."));
  await ctx.turns.start(...address, { message: "Anything else?" });
  await ctx.run();
  expect((await ctx.open())?.status).toBe("completed");

  ctx.model.mockResolvedValueOnce(answer("Delivery sent."));
  ctx.catalog.deliver.mockResolvedValueOnce("sent");
  await ctx.turns.retry(...address, { previewId: fresh.id, actionId: action.id });
  await ctx.run();
  expect(await ctx.open()).toMatchObject({
    status: "completed",
    groups: [{ actions: [{ status: "failed" }] }, { actions: [{ status: "succeeded" }] }],
  });
});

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
  const tools = ctx.model.mock.calls.at(-1)?.[0].tools.map((tool) => tool.name);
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
  const tools = ctx.model.mock.calls.at(-1)?.[0].tools.map((tool) => tool.name);
  expect(tools).toContain("invite");
  expect(ctx.model.mock.calls.at(-1)?.[0].guidance).toBeUndefined();
  const stored = await ctx.store.read(...address);
  expect(stored?.state).toMatchObject({ partialFailure: false });
  const chat = await ctx.open();
  expect(chat?.groups).toHaveLength(1);
  expect(chat?.groups[0]).toMatchObject({
    id: group.id,
    actions: [{ id: action.id, status: "failed", canRetry: false }],
  });
});

it("records a failed delivery when its message cannot be read repeatedly, without writing while it waits", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    kind: "delivering",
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
    canRetry: false,
  });
  await ctx.turns.stop(...address);
  expect((await ctx.open())?.groups[0]?.actions[0]?.canRetry).toBe(true);
});

it("counts only consecutive read errors toward giving up on a delivery", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce(calls("invite", "only"));
  ctx.catalog.execute.mockImplementation(async () => ({
    ...ok,
    kind: "delivering",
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
    kind: "delivering",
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
  expect(await ctx.store.read(...address)).toMatchObject({
    status: "unavailable",
    state: { messages: [{ role: "user" }, { role: "tool", name: "inspect" }] },
  });
  expect(await ctx.open()).toBeNull();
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
    kind: "reviewing",
  });
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.groups[0]?.actions[0]?.status).toBe("reviewing");
  return { ...ctx, group };
};

const stoppedReview = async () => {
  const ctx = await acceptedReview();
  const running = await ctx.store.read(...address);
  assert(running);
  await ctx.store.save(...address, {
    revision: running.revision,
    checkpoint: { state: running.state, status: "stopped" },
  });
  return ctx;
};

it("settles a stopped review before opening its saved evidence", async () => {
  const ctx = await stoppedReview();
  ctx.catalog.readReviewOutcome.mockResolvedValueOnce({
    ...ok,
    kind: "completed",
    citations: [{ kind: "review", recordId: "review", label: "Review", version: "1" }],
  });
  expect(await ctx.turns.evidence(...address, "E1")).toMatchObject({
    citation: { key: "E1", recordId: "review" },
    observations: [{ name: "run_ai_review" }],
  });
  expect(ctx.catalog.cancelReviewOutcome).not.toHaveBeenCalled();
});

it("accepts once and waits on the exact run across worker steps without holding the chat lock", async () => {
  const ctx = await acceptedReview();
  let saved = false;
  ctx.catalog.readReviewOutcome.mockImplementation(async (preview) => {
    expect(ctx.locks.open).toBe(0);
    expect(preview).toMatchObject({ name: "run_ai_review", input: { runId: acceptedRunId } });
    return saved
      ? { ...ok, kind: "completed" }
      : { ...ok, kind: "pending", result: { status: "pending" } };
  });
  expect(await ctx.turns.advance(...address)).toBe("waiting");
  saved = true;
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.groups[0]?.actions[0]).toMatchObject({
    status: "succeeded",
    canRetry: false,
  });
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);

  await ctx.run();
  await ctx.turns.start(...address, { message: "What did the review find?" });
  await ctx.run();
  expect(ctx.model.mock.calls.at(-1)?.[0].messages).toContainEqual(
    expect.objectContaining({
      role: "tool",
      name: "run_ai_review",
      result: { status: "ok", phase: "execution" },
    }),
  );
});

it.each([
  ["ok", "succeeded"],
  ["cancelled", "stopped"],
])("records %s atomically when Stop races a review", async (outcome, actionStatus) => {
  const ctx = await acceptedReview();
  ctx.catalog.cancelReviewOutcome.mockResolvedValueOnce({
    ...ok,
    kind: outcome === "ok" ? "completed" : "stopped",
    result: { status: outcome },
  });
  expect(await ctx.turns.stop(...address)).toMatchObject({
    status: "stopped",
    groups: [{ actions: [{ status: actionStatus, canRetry: false }] }],
  });
  expect(ctx.catalog.cancelReviewOutcome).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: "run_ai_review" }),
  );
  expect(ctx.catalog.readReviewOutcome).not.toHaveBeenCalled();
  expect(await ctx.turns.advance(...address)).toBe("finished");
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);

  await ctx.turns.start(...address, { message: "What did the review find?" });
  await ctx.run();
  const receipts = ctx.model.mock.calls
    .at(-1)?.[0]
    .messages.filter((message) => message.role === "tool" && message.name === "run_ai_review");
  expect(receipts).toMatchObject([
    { result: { status: "ok", phase: "preview" } },
    ...(outcome === "ok" ? [{ result: { status: "ok", phase: "execution" } }] : []),
  ]);
});

it("records a saved review for the next turn when opening a stopped conversation", async () => {
  const ctx = await stoppedReview();
  ctx.catalog.readReviewOutcome.mockResolvedValueOnce({ ...ok, kind: "completed" });
  expect(await ctx.open()).toMatchObject({
    groups: [{ actions: [{ status: "succeeded", canRetry: false }] }],
  });

  await ctx.turns.start(...address, { message: "What did the review find?" });
  await ctx.run();
  expect(ctx.model.mock.calls.at(-1)?.[0].messages).toContainEqual(
    expect.objectContaining({
      role: "tool",
      name: "run_ai_review",
      result: { status: "ok", phase: "execution" },
    }),
  );
});

it.each([
  ["stop", "failed"],
  ["stop", "unconfirmed"],
  ["open", "failed"],
  ["open", "unconfirmed"],
] as const)(
  "settles the review on %s with its %s outcome and makes it retryable",
  async (command, outcome) => {
    const ctx = command === "stop" ? await acceptedReview() : await stoppedReview();
    const resolveOutcome =
      command === "stop" ? ctx.catalog.cancelReviewOutcome : ctx.catalog.readReviewOutcome;
    resolveOutcome.mockImplementationOnce(async (approved) => ({
      ...ok,
      kind: "failed",
      result: { status: outcome },
      retry: approved,
    }));

    const stopped = await ctx.turns[command](...address);

    expect(stopped).toMatchObject({
      status: "stopped",
      groups: [{ actions: [{ status: "failed", canRetry: true, result: { status: outcome } }] }],
    });
    expect(stopped?.progress.at(-1)).toMatchObject({
      name: "run_ai_review",
      status: outcome,
    });

    await ctx.turns.start(...address, { message: "What happened with the review?" });
    await ctx.run();
    expect(ctx.model.mock.calls.at(-1)?.[0].messages).toContainEqual(
      expect.objectContaining({
        role: "tool",
        name: "run_ai_review",
        result: { status: outcome, phase: "execution" },
      }),
    );
  },
);

it("preserves a reviewing action when cancellation cannot confirm the run, then records its saved outcome", async () => {
  const ctx = await acceptedReview();
  ctx.catalog.cancelReviewOutcome.mockResolvedValueOnce(undefined);
  await expect(ctx.turns.stop(...address)).rejects.toThrow("Could not settle the stopped review");
  expect(await ctx.open()).toMatchObject({
    status: "running",
    groups: [{ actions: [{ status: "reviewing", canRetry: false }] }],
  });
  ctx.catalog.readReviewOutcome.mockResolvedValueOnce({ ...ok, kind: "completed" });
  expect(await ctx.turns.advance(...address)).toBe("progressed");
  expect((await ctx.open())?.groups[0]?.actions[0]?.status).toBe("succeeded");
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it.each(["worker", "Stop"] as const)("requires a fresh review after %s", async (settler) => {
  const ctx = await acceptedReview();
  const resolveOutcome =
    settler === "Stop" ? ctx.catalog.cancelReviewOutcome : ctx.catalog.readReviewOutcome;
  resolveOutcome.mockImplementationOnce(async (approved) => ({
    ...ok,
    kind: "failed",
    result: { status: "unconfirmed" },
    retry: approved,
  }));
  if (settler === "Stop") {
    await ctx.turns.stop(...address);
  } else {
    await ctx.run();
  }
  const action = (await ctx.open())?.groups[0]?.actions[0];
  assert(action);
  expect(action).toMatchObject({ status: "failed", canRetry: true });
  ctx.catalog.preview.mockImplementationOnce(async (name, input, source) => ({
    ...ok,
    preview: proposal(name, {
      ...input,
      runId: source === "retry" ? crypto.randomUUID() : input.runId,
    }),
  }));
  const retried = await ctx.turns.retry(...address, {
    previewId: ctx.group.id,
    actionId: action.id,
  });
  expect(retried?.status).toBe("awaiting_approval");
  const replacement = retried?.groups.at(-1)?.actions[0]?.preview;
  expect(replacement?.name).toBe("run_ai_review");
  expect(z.uuid().parse(replacement?.input.runId)).not.toBe(acceptedRunId);
  expect(ctx.catalog.preview).toHaveBeenLastCalledWith(
    "run_ai_review",
    action.preview.input,
    "retry",
  );
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it("retains an accepted run when reading its status fails and recovers the saved result on the next step", async () => {
  const ctx = await acceptedReview();
  ctx.catalog.readReviewOutcome.mockRejectedValueOnce(new Error("Database unavailable"));
  await expect(ctx.turns.advance(...address)).rejects.toThrow("Database unavailable");
  ctx.catalog.readReviewOutcome.mockResolvedValueOnce({ ...ok, kind: "completed" });
  await ctx.run();
  expect((await ctx.open())?.groups[0]?.actions[0]?.status).toBe("succeeded");
  expect(ctx.catalog.execute).toHaveBeenCalledTimes(1);
});

it("observes a review cancelled from another interface as stopped without offering a retry", async () => {
  const ctx = await acceptedReview();
  ctx.catalog.readReviewOutcome.mockResolvedValueOnce({
    ...ok,
    kind: "stopped",
    result: { status: "cancelled" },
  });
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
  expect(ctx.catalog.execute.mock.calls.map(([preview]) => preview.input.to)).toEqual(["first"]);
});

it("declines every waiting action in a group and leaves other groups awaiting approval", async () => {
  const ctx = await fixture();
  ctx.model.mockResolvedValueOnce({
    kind: "calls",
    calls: [
      { name: "invite", input: { to: "first" } },
      { name: "invite", input: { to: "second" } },
      { name: "delete_application", input: { applicationId: "app" } },
    ],
  });
  await ctx.run();
  const [invites, deletion] = (await ctx.open())?.groups ?? [];
  assert.isDefined(invites);
  assert.isDefined(deletion);

  const declined = await ctx.turns.decline(...address, { previewId: invites.id });
  expect(declined?.status).toBe("awaiting_approval");
  expect(declined?.groups.map((group) => group.actions.map((action) => action.status))).toEqual([
    ["declined", "declined"],
    ["waiting"],
  ]);
  await expect(ctx.turns.decline(...address, { previewId: deletion.id })).resolves.toMatchObject({
    status: "completed",
  });
  expect(ctx.catalog.execute).not.toHaveBeenCalled();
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

it("reads records from the new question and its attached page without approval", async () => {
  const ctx = await fixture();
  await ctx.run();
  const named = "k7m2p9x4n6rt";
  const onPage = "h7m2p9x4n6rt";
  await ctx.turns.start(...address, {
    message: `Compare this application with ${named}.`,
    page: `/app/workspace/applications/workshop-saturdays-${onPage}`,
  });
  ctx.model.mockResolvedValueOnce({
    kind: "calls",
    calls: [
      { name: "get_application", input: { applicationId: named } },
      { name: "get_application", input: { applicationId: onPage } },
    ],
  });
  await ctx.run();
  expect(ctx.catalog.read.mock.calls).toEqual([
    ["get_application", { applicationId: named }],
    ["get_application", { applicationId: onPage }],
  ]);
  expect(await ctx.open()).toMatchObject({ status: "completed", groups: [] });
});

it.each(["direct", "approved"] as const)(
  "records the turn cap on the %s read path",
  async (path) => {
    const ctx = await fixture();
    const name = "get_application";
    const input = { applicationId: "abcdefgh1234" };
    ctx.model.mockResolvedValueOnce({ kind: "calls", calls: [{ name, input }] });
    if (path === "approved") {
      await ctx.run();
      const group = (await ctx.open())?.groups[0];
      assert.isDefined(group);
      await approve(ctx, group.id);
    }

    const pending = await ctx.store.read(...address);
    assert.isNotNull(pending);
    assert.isNotNull(
      await ctx.store.save(...address, {
        revision: pending.revision,
        checkpoint: {
          status: pending.status,
          state: { ...pending.state, scope: [input.applicationId], bodyReads: 32 },
        },
      }),
    );

    await ctx.run();
    const result =
      path === "approved" ? { phase: "execution", status: "read_limit" } : { status: "read_limit" };
    expect((await ctx.store.read(...address))?.state.messages).toContainEqual(
      expect.objectContaining({ role: "tool", name, input, result }),
    );
    expect(ctx.catalog.read).not.toHaveBeenCalled();
  },
);

it("records an unavailable result for an unoffered model tool", async () => {
  const ctx = await fixture();
  const name = "unknown_tool";
  const input = {};
  ctx.model.mockResolvedValueOnce({ kind: "calls", calls: [{ name, input }] });

  await ctx.run();

  expect((await ctx.store.read(...address))?.state.messages).toContainEqual(
    expect.objectContaining({ role: "tool", name, input, result: { status: "unavailable_tool" } }),
  );
  expect(ctx.catalog.read).not.toHaveBeenCalled();
  expect(ctx.catalog.preview).not.toHaveBeenCalled();
});

it("lets a new turn read after the previous turn exhausted its body-read allowance", async () => {
  const ctx = await fixture();
  await ctx.run();
  const previous = await ctx.store.read(...address);
  assert.isNotNull(previous);
  const applicationId = "abcdefgh1234";
  // Start from a completed turn whose prior reads filled the allowance.
  assert.isNotNull(
    await ctx.store.save(...address, {
      revision: previous.revision,
      checkpoint: {
        status: previous.status,
        state: { ...previous.state, scope: [applicationId], bodyReads: 32 },
      },
    }),
  );
  await ctx.turns.start(...address, { message: "What changed in that application?" });
  ctx.model.mockResolvedValueOnce({
    kind: "calls",
    calls: [{ name: "get_application", input: { applicationId } }],
  });
  await ctx.run();
  expect(ctx.catalog.read).toHaveBeenCalledExactlyOnceWith("get_application", { applicationId });
  expect(await ctx.open()).toMatchObject({ status: "completed", groups: [] });
});

it("waits for approval the first time and then reads the same record without another approval", async () => {
  const ctx = await fixture();
  const applicationId = "abcdefgh1234";
  const decision = {
    kind: "calls",
    calls: [{ name: "get_application", input: { applicationId } }],
  } satisfies AssistantDecision;
  ctx.model.mockResolvedValueOnce(decision).mockResolvedValueOnce(decision);
  await ctx.run();
  expect(ctx.catalog.read).not.toHaveBeenCalled();
  const group = (await ctx.open())?.groups[0];
  assert.isDefined(group);
  expect(group.actions[0]?.preview.effects[0]).toContain(applicationId);
  await approve(ctx, group.id);
  await ctx.run();
  expect(ctx.catalog.read.mock.calls).toEqual([
    ["get_application", { applicationId }],
    ["get_application", { applicationId }],
  ]);
  expect(await ctx.open()).toMatchObject({
    status: "completed",
    groups: [{ actions: [{ status: "succeeded" }] }],
  });
  expect((await ctx.store.read(...address))?.state.bodyReads).toBe(2);
});

it.each(["unavailable", "throws"])(
  "does not offer retry when an approved record read %s",
  async (failure) => {
    const ctx = await fixture();
    const applicationId = "abcdefgh1234";
    ctx.model.mockResolvedValueOnce({
      kind: "calls",
      calls: [{ name: "get_application", input: { applicationId } }],
    });
    await ctx.run();
    if (failure === "throws") {
      ctx.catalog.read.mockRejectedValueOnce(new Error("Read failed"));
    } else {
      ctx.catalog.read.mockResolvedValueOnce({
        result: { status: "unavailable" },
        dependencies: [],
        citations: [],
      });
    }
    ctx.model.mockResolvedValueOnce(answer("Done."));
    const group = (await ctx.open())?.groups[0];
    assert.isDefined(group);
    await approve(ctx, group.id);
    await ctx.run();
    expect((await ctx.open())?.groups[0]?.actions[0]).toMatchObject({
      status: "failed",
      canRetry: false,
    });
  },
);

it("records the outcomes of deferred calls that depend on settled actions", async () => {
  const { catalog } = await fixture();
  const state = initialState();
  const group = {
    id: "batch",
    actions: [],
    settled: [
      { id: "saved", status: "succeeded" as const, position: 0 },
      { id: "outdated", status: "stale" as const, position: 1 },
    ],
  };
  state.groups.push(group);
  state.deferred.push(
    { id: "follow", name: "inspect", input: { n: 1 }, after: ["saved"] },
    { id: "blocked", name: "inspect", input: { n: 2 }, after: ["outdated"] },
  );
  await prepareDeferred(state, catalog);
  expect(state.messages).toMatchObject([
    { callId: "follow", input: { n: 1 }, result: { status: "ok" } },
    {
      callId: "blocked",
      input: { n: 2 },
      result: { status: "blocked", prerequisites: ["outdated"] },
    },
  ]);
});

it("publishes the budget retry time on a failed turn and clears it on a new question", async () => {
  const ctx = await fixture();
  const retryAt = "2026-12-03T08:30:00.000Z";
  ctx.model.mockRejectedValueOnce(new ProviderSpendLimitError(retryAt));
  await ctx.run();
  expect(await ctx.open()).toMatchObject({ status: "failed", failure: { kind: "limit", retryAt } });
  await ctx.turns.start(...address, { message: "What changed?" });
  expect(await ctx.open()).not.toHaveProperty("failure");
});

it("does not label a later generic failure as the shared limit after a failed action is retried", async () => {
  const ctx = await fixture();
  const retryAt = "2026-12-03T08:30:00.000Z";
  ctx.model.mockResolvedValueOnce(calls("invite", "failed write"));
  ctx.catalog.execute.mockResolvedValueOnce({
    ...ok,
    kind: "failed",
    result: { status: "invalid" },
    retry: proposal("invite", { to: "failed write" }),
  });
  ctx.model.mockRejectedValueOnce(new ProviderSpendLimitError(retryAt));
  await ctx.run();
  const original = (await ctx.open())?.groups[0];
  assert(original);
  await approve(ctx, original.id);
  await ctx.run();
  expect(await ctx.open()).toMatchObject({ status: "failed", failure: { kind: "limit", retryAt } });
  const failed = original.actions[0];
  assert(failed);
  const retried = await ctx.turns.retry(...address, {
    previewId: original.id,
    actionId: failed.id,
  });
  expect(retried).not.toHaveProperty("failure");
  ctx.model.mockRejectedValueOnce(new Error("provider down"));
  const fresh = retried?.groups[1];
  assert(fresh);
  await approve(ctx, fresh.id);
  await ctx.run();
  const final = await ctx.open();
  expect(final?.failure).toEqual({ kind: "step" });
});

it("keeps a failed turn's failure when retrying a failed action finds no fresh preview", async () => {
  const ctx = await fixture();
  const retryAt = "2026-12-03T08:30:00.000Z";
  ctx.model.mockResolvedValueOnce(calls("invite", "failed write"));
  ctx.catalog.execute.mockResolvedValueOnce({
    ...ok,
    kind: "failed",
    result: { status: "invalid" },
    retry: proposal("invite", { to: "failed write" }),
  });
  ctx.model.mockRejectedValueOnce(new ProviderSpendLimitError(retryAt));
  await ctx.run();
  const original = (await ctx.open())?.groups[0];
  assert(original);
  await approve(ctx, original.id);
  await ctx.run();
  const failed = original.actions[0];
  assert(failed);
  ctx.catalog.preview.mockResolvedValueOnce({ ...ok, result: { status: "unavailable" } });
  const retried = await ctx.turns.retry(...address, {
    previewId: original.id,
    actionId: failed.id,
  });
  expect(retried).toMatchObject({ status: "failed", failure: { kind: "limit", retryAt } });
  expect(retried?.error).toBeTruthy();
});

it("records a spend refusal with no time as a step failure with its real message", async () => {
  const ctx = await fixture();
  ctx.model.mockRejectedValueOnce(new ProviderSpendLimitError());
  await ctx.run();
  const open = await ctx.open();
  expect(open?.status).toBe("failed");
  expect(open?.failure).toEqual({ kind: "step" });
  expect(open?.error).toBe(new ProviderSpendLimitError().message);
});

it.each([
  ["nothing changes", async () => {}],
  [
    "the chat is deleted",
    async (ctx: Awaited<ReturnType<typeof fixture>>) => {
      expect(await ctx.turns.remove(...address)).toBe(true);
    },
  ],
  [
    "the chat loses access",
    async (ctx: Awaited<ReturnType<typeof fixture>>) => {
      ctx.catalog.permits.mockResolvedValue(false);
    },
  ],
  [
    "provider consent is withdrawn",
    async (ctx: Awaited<ReturnType<typeof fixture>>) => {
      vi.mocked(ctx.store.getConsent).mockResolvedValue(false);
    },
  ],
])("finishes the provider admission when %s during a model request", async (_name, change) => {
  const ctx = await fixture();
  const finish = holdModelReply(ctx);
  const first = ctx.turns.advance(...address);
  await vi.waitFor(() => expect(ctx.model).toHaveBeenCalledOnce());
  await change(ctx);
  finish(answer("Late reply."));
  await first;
  expect(ctx.finishAdmission).toHaveBeenCalledExactlyOnceWith(
    { ...address[0], provenance: { interface: "assistant" } },
    address[1],
    "admission",
  );
});
