import { expect, vi } from "vite-plus/test";

import { conversationState, initialState } from "@merit/assistant/domain";
import type { AssistantModel } from "@merit/assistant/model";
import { createAssistantTurns, type AssistantRuntimeCatalog } from "@merit/assistant/server";
import { bindAssistantTurnStore, createAssistantStore } from "@merit/assistant/server/store";
import { withDatabase } from "@merit/db";
import { providerAdmissionLimits } from "@merit/organizations/domain";
import { workspaceTest } from "@merit/organizations/testing/workspace";

import { createAssistantHost } from "../src/server/assistant/host.server";

const owner = { userId: "birch-manager" };
const workspace = "birch";
const it = workspaceTest.extend("runtime", { scope: "file" }, async ({ database }) =>
  database.createRuntimeConnection(),
);

const hostFor = (runtimeUrl: string) =>
  createAssistantHost(
    {
      database: (operation) => withDatabase(runtimeUrl, operation),
      invitationOrigin: "https://merit.test",
      startReviewerMessage: async () => true,
      notifyConversationStopped: async () => {},
      wakeConversation: async () => true,
    },
    { provider: "openai", apiKey: "test", model: "gpt-4.1-mini" } as const,
  );

const fill = (
  database: { client: { query: (text: string, values?: unknown[]) => Promise<unknown> } },
  count: number,
  age: string,
  finished: boolean,
) =>
  database.client.query(
    `insert into provider_admissions (organization_id, user_id, kind, started_at, finished_at)
     select 'birch', 'birch-manager', 'assistant_step', statement_timestamp() - $2::interval,
       case when $3 then statement_timestamp() - $2::interval else null end
     from generate_series(1, $1)`,
    [count, age, finished],
  );

const idle = () => ({ state: initialState(), status: "idle" as const });

const reset = (database: { client: { query: (text: string) => Promise<unknown> } }) =>
  database.client.query(
    "delete from provider_admissions where organization_id = 'birch'; delete from assistant_conversations where organization_id = 'birch'",
  );

it("returns 429 when the person already has a running conversation", async ({
  database,
  runtime,
}) => {
  await reset(database);
  const store = createAssistantStore((operation) => withDatabase(runtime, operation));
  await store.setConsent(owner, workspace, true);
  const first = await store.create(owner, workspace, idle());
  const second = await store.create(owner, workspace, idle());
  const host = hostFor(runtime);
  const signal = new AbortController().signal;
  const started = await host.command(
    owner,
    workspace,
    { action: "start", id: first.id, message: "What needs attention?" },
    signal,
  );
  expect(started.status).toBe(202);

  const refused = await host.command(
    owner,
    workspace,
    { action: "start", id: second.id, message: "And another" },
    signal,
  );
  expect(refused.status).toBe(429);
  expect(await refused.json()).toEqual({ status: "rate_limited", reason: "conversation" });
  expect(await store.read(owner, workspace, second.id)).toMatchObject({ status: "idle" });
});

it("returns 429 when the workspace budget is spent and does not mark the conversation running", async ({
  database,
  runtime,
}) => {
  await reset(database);
  const store = createAssistantStore((operation) => withDatabase(runtime, operation));
  await store.setConsent(owner, workspace, true);
  await fill(database, providerAdmissionLimits.hourly, "0 seconds", true);
  const chat = await store.create(owner, workspace, idle());
  const refused = await hostFor(runtime).command(
    owner,
    workspace,
    { action: "start", id: chat.id, message: "What needs attention?" },
    new AbortController().signal,
  );
  expect(refused.status).toBe(429);
  const body = (await refused.json()) as { status: string; reason: string; retryAt: string };
  expect(body).toMatchObject({ status: "rate_limited", reason: "budget" });
  // The hour frees an hour after its oldest call started, which was just now.
  expect(Math.abs(new Date(body.retryAt).getTime() - Date.now() - 60 * 60 * 1000)).toBeLessThan(
    60 * 1000,
  );
  expect(await store.read(owner, workspace, chat.id)).toMatchObject({ status: "idle" });
  const admitted = await database.client.query<{ count: string }>(
    "select count(*) from provider_admissions where organization_id = 'birch'",
  );
  expect(admitted.rows[0]?.count).toBe(String(providerAdmissionLimits.hourly));
});

const turnsFor = (runtimeUrl: string, model: AssistantModel) => {
  const store = createAssistantStore((operation) => withDatabase(runtimeUrl, operation));

  const catalog = (): AssistantRuntimeCatalog => ({
    list: async () => [],
    permits: async () => true,
    preview: vi.fn(),
    execute: vi.fn(),
    read: vi.fn(),
    deliver: vi.fn(),
    retryDelivery: vi.fn(),
    readReviewOutcome: vi.fn(),
    cancelReviewOutcome: vi.fn(),
  });

  const turns = createAssistantTurns({
    store: bindAssistantTurnStore({ store, catalog }),
    model,
    catalog,
  });
  return { store, turns };
};

it("starts and completes a conversation while a grant command holds the workspace shared lock", async ({
  database,
  runtime,
}) => {
  await reset(database);
  const connection = new URL(runtime);
  connection.searchParams.set("options", "-c lock_timeout=500ms");
  const model = vi
    .fn<AssistantModel>()
    .mockResolvedValueOnce({
      kind: "calls",
      calls: [
        {
          name: "read_observation",
          input: {
            observation: 0,
            cursor: 0,
            section: "result",
          },
        },
      ],
    })
    .mockResolvedValue({ kind: "answer", text: "Done." });
  const { store, turns } = turnsFor(connection.toString(), model);
  await store.setConsent(owner, workspace, true);
  const state = initialState();
  const result = { status: "ok", title: "Recorded before this turn" };
  state.messages.push({ role: "tool", name: "inspect", input: {}, result, citations: [] });
  const chat = await store.create(owner, workspace, { state, status: "idle" });
  const address = [owner, workspace, chat.id] as const;

  await database.client.query("begin");
  try {
    await database.client.query("select id from organizations where id = $1 for share", [
      workspace,
    ]);
    const started = await hostFor(connection.toString()).command(
      owner,
      workspace,
      { action: "start", id: chat.id, message: "Hello" },
      new AbortController().signal,
    );
    expect(started.status).toBe(202);
    expect(await turns.advance(...address)).toBe("progressed");
    expect(await turns.advance(...address)).toBe("progressed");
    const receipt = model.mock.calls[1]?.[0].messages.find(
      (message) => message.role === "tool" && message.name === "read_observation",
    );
    expect(receipt).toMatchObject({ role: "tool", result: { status: "ok" } });
    expect(receipt?.role === "tool" && receipt.result.text).toContain(result.title);
    expect(await turns.open(...address)).toMatchObject({ status: "completed" });
  } finally {
    await database.client.query("rollback");
  }
});

it("returns 429 when in-flight calls and the hourly cap are both full", async ({
  database,
  runtime,
}) => {
  await reset(database);
  const store = createAssistantStore((operation) => withDatabase(runtime, operation));
  await store.setConsent(owner, workspace, true);
  await fill(
    database,
    providerAdmissionLimits.hourly - providerAdmissionLimits.inFlight,
    "0 seconds",
    true,
  );
  await fill(database, providerAdmissionLimits.inFlight, "0 seconds", false);
  const chat = await store.create(owner, workspace, idle());
  const refused = await hostFor(runtime).command(
    owner,
    workspace,
    { action: "start", id: chat.id, message: "What needs attention?" },
    new AbortController().signal,
  );
  expect(refused.status).toBe(429);
  expect(await refused.json()).toMatchObject({ status: "rate_limited", reason: "budget" });
  expect(await store.read(owner, workspace, chat.id)).toMatchObject({ status: "idle" });
});

it("waits without calling the model when the workspace has two provider calls in flight", async ({
  database,
  runtime,
}) => {
  await reset(database);
  const model = vi.fn(async () => ({ kind: "answer" as const, text: "Done." }));
  const { store, turns } = turnsFor(runtime, model);
  await store.setConsent(owner, workspace, true);
  const chat = await store.create(owner, workspace, idle());
  await turns.start(owner, workspace, chat.id, { message: "What needs attention?" });
  await fill(database, providerAdmissionLimits.inFlight, "0 seconds", false);

  expect(await turns.advance(owner, workspace, chat.id)).toBe("waiting");
  expect(model).not.toHaveBeenCalled();
  const stored = await store.read(owner, workspace, chat.id);
  expect(stored?.status).toBe("running");
  expect(conversationState.parse(stored?.state).steps).toBe(0);
});

it("fails the turn when the hourly cap is full and two calls are still in flight", async ({
  database,
  runtime,
}) => {
  await reset(database);
  const model = vi.fn(async () => ({ kind: "answer" as const, text: "Done." }));
  const { store, turns } = turnsFor(runtime, model);
  await store.setConsent(owner, workspace, true);
  const chat = await store.create(owner, workspace, idle());
  await turns.start(owner, workspace, chat.id, { message: "What needs attention?" });
  await fill(
    database,
    providerAdmissionLimits.hourly - providerAdmissionLimits.inFlight,
    "0 seconds",
    true,
  );
  await fill(database, providerAdmissionLimits.inFlight, "0 seconds", false);

  expect(await turns.advance(owner, workspace, chat.id)).toBe("progressed");
  expect(model).not.toHaveBeenCalled();
  const open = await turns.open(owner, workspace, chat.id);
  expect(open).toMatchObject({
    status: "failed",
    error: "This workspace has reached its Merit AI limit. Ask again later.",
  });
  expect(open?.failure).toMatchObject({ kind: "limit" });
  expect(open?.failure).toHaveProperty("retryAt");
});

it("fails the turn when an assistant step is over the hourly budget", async ({
  database,
  runtime,
}) => {
  await reset(database);
  const model = vi.fn(async () => ({ kind: "answer" as const, text: "Done." }));
  const { store, turns } = turnsFor(runtime, model);
  await store.setConsent(owner, workspace, true);
  const chat = await store.create(owner, workspace, idle());
  await turns.start(owner, workspace, chat.id, { message: "What needs attention?" });
  await fill(database, providerAdmissionLimits.hourly, "0 seconds", true);

  expect(await turns.advance(owner, workspace, chat.id)).toBe("progressed");
  expect(model).not.toHaveBeenCalled();
  const open = await turns.open(owner, workspace, chat.id);
  expect(open).toMatchObject({
    status: "failed",
    error: "This workspace has reached its Merit AI limit. Ask again later.",
  });
  expect(open?.failure).toMatchObject({ kind: "limit" });
  expect(open?.failure).toHaveProperty("retryAt");
});
