import { and, eq, sql } from "drizzle-orm";
import { assert, expect, vi } from "vite-plus/test";

import { appUsers } from "@merit/auth/schema";
import { withDatabase } from "@merit/db";
import { memberships, organizations } from "@merit/organizations/schema";
import { actor, workspaceTest, workspaceSlug } from "@merit/organizations/testing/workspace";
import { readWorkspace, writeWorkspace } from "@merit/organizations/transactions";

import { selectModelHistory } from "../src/domain/history";
import { readObservation } from "../src/domain/observation";
import {
  initialState,
  newAction,
  recordReceipt,
  savedEvidence,
  type Action,
} from "../src/domain/state";
import { assistantConversations } from "../src/server/persistence/assistant-schema";
import {
  AssistantConversationBusy,
  createAssistantStore,
} from "../src/server/persistence/commands/store";
import { readWorkerObservation } from "../src/server/persistence/observations";

const preview = { name: "test", input: {}, targets: [], effects: [] };

const storedAction = (overrides: Partial<Action> & Pick<Action, "status">): Action => ({
  ...newAction(preview),
  ...overrides,
});

const admin = { userId: "birch-manager" };
const it = workspaceTest
  .extend("runtimeUrl", { scope: "file" }, async ({ database }) =>
    database.createRuntimeConnection("worker"),
  )
  .extend("webUrl", { scope: "file" }, async ({ database }) =>
    database.createRuntimeConnection("web"),
  )
  .extend("store", async ({ runtimeUrl, webUrl }) => {
    const worker = createAssistantStore((op) => withDatabase(runtimeUrl, op));
    const web = createAssistantStore((op) => withDatabase(webUrl, op));
    return { ...worker, setConsent: web.setConsent };
  });

it("permanently invalidates only conversations which used a removed role", async ({
  db,
  store,
}) => {
  await store.setConsent(admin, "birch", true);
  const used = await store.create(admin, "birch", {
    status: "awaiting_approval",
    state: { ...initialState(), dependencies: [{ kind: "grants" }] },
  });
  const empty = await store.create(admin, "birch");
  const member = eq(memberships.userId, admin.userId);
  await db
    .update(memberships)
    .set({ role: "reviewer", administration: "administrator" })
    .where(member);
  await db.update(memberships).set({ role: "program_manager" }).where(member);
  expect(await store.read(admin, "birch", used.id)).toMatchObject({
    status: "unavailable",
    revision: 1,
  });
  expect(await store.read(admin, "birch", empty.id)).toMatchObject({ status: "idle" });
  expect(
    await store.save(admin, "birch", used.id, {
      revision: 0,
      checkpoint: { status: "running", state: initialState() },
    }),
  ).toBeNull();
  expect(
    await store.save(admin, "birch", used.id, {
      revision: 1,
      checkpoint: { status: "running", state: initialState() },
    }),
  ).toBeNull();
});

it("refuses to mark a second conversation running for the same person", async ({ store }) => {
  await store.setConsent(admin, "birch", true);
  const first = await store.create(admin, "birch");
  const second = await store.create(admin, "birch");
  expect(
    await store.save(admin, "birch", first.id, {
      revision: 0,
      checkpoint: { status: "running", state: initialState() },
    }),
  ).toMatchObject({ status: "running" });
  await expect(
    store.save(admin, "birch", second.id, {
      revision: 0,
      checkpoint: { status: "running", state: initialState() },
    }),
  ).rejects.toBeInstanceOf(AssistantConversationBusy);
  expect(await store.read(admin, "birch", second.id)).toMatchObject({ status: "idle" });
});

it("requires administrator consent for the specific workspace", async ({ db, store, webUrl }) => {
  expect(await store.getConsent(actor, workspaceSlug)).toBe(false);
  await expect(store.create(actor, workspaceSlug)).rejects.toMatchObject({
    code: "consent_required",
  });
  await expect(store.setConsent(actor, workspaceSlug, true)).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(store.setConsent(admin, workspaceSlug, true)).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(
    withDatabase(webUrl, (runtime) =>
      writeWorkspace(runtime, actor.userId, workspaceSlug, (tx) =>
        tx.execute(
          sql`insert into assistant_consents (organization_id, granted_by) values ('alder', 'dana')`,
        ),
      ),
    ),
  ).rejects.toMatchObject({ cause: { code: "42501" } });
  await db
    .update(memberships)
    .set({ administration: "administrator" })
    .where(eq(memberships.userId, actor.userId));
  expect(await store.setConsent(actor, workspaceSlug, true)).toEqual({ enabled: true, ending: [] });
  expect(await store.getConsent(actor, workspaceSlug)).toBe(true);
  expect(await store.getConsent(admin, "birch")).toBe(false);
  expect(await store.setConsent(actor, workspaceSlug, false)).toEqual({
    enabled: false,
    ending: [],
  });
});

it("lets only the demo participant enable live AI for their isolated copy", async ({
  db,
  store,
}) => {
  await db
    .update(organizations)
    .set({ kind: "demo", demoExpiresAt: new Date(Date.now() + 86400000), demoSeedVersion: 1 })
    .where(eq(organizations.slug, workspaceSlug));
  await expect(store.setConsent(admin, workspaceSlug, true)).rejects.toMatchObject({
    code: "forbidden",
  });
  await store.setConsent(actor, workspaceSlug, true);
  expect(await store.getConsent(actor, workspaceSlug)).toBe(true);
  const chat = await store.create(actor, workspaceSlug, {
    status: "running",
    state: initialState(),
  });
  expect(await store.setConsent(actor, workspaceSlug, false)).toMatchObject({
    enabled: false,
    ending: [chat.id],
  });
});

it("audits each effective consent change with the administrator and the workspace AI scope", async ({
  store,
  database,
}) => {
  const grantor = { ...admin, provenance: { interface: "mcp" as const, clientId: "governance" } };
  await Promise.all([
    store.setConsent(grantor, "birch", true),
    store.setConsent(grantor, "birch", true),
  ]);
  const grant = await database.client.query<{ granted_at: Date }>(
    "SELECT * FROM assistant_consents",
  );
  expect(grant.rows).toMatchObject([{ granted_by: admin.userId, scope: "merit_ai" }]);
  expect(grant.rows[0]?.granted_at).toBeInstanceOf(Date);

  await store.setConsent(admin, "birch", false);
  await store.setConsent(admin, "birch", false);
  const events = await database.client.query(
    "SELECT action, organization_id, actor_user_id, provenance, details FROM audit_events ORDER BY action",
  );
  expect(events.rows).toEqual([
    {
      action: "assistant_consent.granted",
      organization_id: "birch",
      actor_user_id: admin.userId,
      provenance: grantor.provenance,
      details: { scope: "merit_ai" },
    },
    {
      action: "assistant_consent.revoked",
      organization_id: "birch",
      actor_user_id: admin.userId,
      provenance: { interface: "web" },
      details: { scope: "merit_ai" },
    },
  ]);
});

it("isolates chat content and worker discovery by workspace, owner and membership lifetime", async ({
  db,
  store,
  runtimeUrl,
}) => {
  await db
    .insert(memberships)
    .values({ organizationId: "birch", userId: actor.userId, role: "reviewer" });
  await store.setConsent(admin, "birch", true);
  const source = {
    kind: "assignment",
    recordId: "private",
    version: "1",
    key: "E1",
    label: "Private review",
  };
  const chat = await store.create(actor, "birch", {
    status: "running",
    state: {
      ...initialState(),
      messages: [
        { role: "user", text: "Confidential" },
        {
          role: "tool",
          name: "get_reviewer_assignment",
          input: {},
          result: { status: "ok" },
          citations: [source],
        },
      ],
      sources: [source],
      dependencies: [{ kind: "membership" }],
      groups: [{ id: "group", actions: [storedAction({ status: "approved" })] }],
    },
  });
  expect(chat.state.sources).toEqual([source]);
  expect(await store.needingWork()).toEqual([
    { id: chat.id, revision: 0, userId: actor.userId, workspaceSlug: "birch" },
  ]);
  expect(await store.needingWork(1, chat.id)).toEqual([]);
  expect(await store.list(admin, "birch")).toEqual({ entries: [], next: null });
  expect(await store.read(actor, workspaceSlug, chat.id)).toBeNull();
  expect(await store.remove(admin, "birch", chat.id)).toBe(false);
  const raw = await withDatabase(runtimeUrl, (runtime) =>
    readWorkspace(runtime, admin.userId, "birch", (tx) =>
      tx.execute(sql`select * from assistant_conversations`),
    ),
  );
  expect(raw.rows).toEqual([]);
  await withDatabase(runtimeUrl, (runtime) =>
    readWorkspace(runtime, admin.userId, "birch", async (tx) => {
      expect((await tx.execute(sql`select * from assistant_messages`)).rows).toEqual([]);
      expect((await tx.execute(sql`select * from assistant_sources`)).rows).toEqual([]);
      expect((await tx.execute(sql`select * from assistant_actions`)).rows).toEqual([]);
      expect((await tx.execute(sql`select * from assistant_dependencies`)).rows).toEqual([]);
    }),
  );
  await expect(
    withDatabase(runtimeUrl, (runtime) =>
      writeWorkspace(runtime, admin.userId, "birch", (tx) =>
        tx.execute(
          sql`insert into assistant_dependencies(conversation_id, position, kind) values (${chat.id}, 1, 'grants')`,
        ),
      ),
    ),
  ).rejects.toMatchObject({ cause: { code: "42501" } });

  await expect(
    withDatabase(runtimeUrl, (runtime) =>
      writeWorkspace(runtime, admin.userId, "birch", (tx) =>
        tx.execute(sql`insert into assistant_messages(conversation_id, position, message)
          values (${chat.id}, 2, '{"role":"user","text":"intruder"}'::jsonb)`),
      ),
    ),
  ).rejects.toMatchObject({ cause: { code: "42501" } });

  await db.delete(memberships).where(eq(memberships.role, "reviewer"));
  await db
    .insert(memberships)
    .values({ organizationId: "birch", userId: actor.userId, role: "reviewer" });
  expect(await store.needingWork()).toEqual([]);
  expect(await store.read(actor, "birch", chat.id)).toBeNull();
});

it("discovers stopped reviews and unconfirmed deliveries in available chats", async ({ store }) => {
  await store.setConsent(admin, "birch", true);

  const stopped = (action: Partial<Action> & Pick<Action, "status">) => ({
    status: "stopped" as const,
    state: { ...initialState(), groups: [{ id: "group", actions: [storedAction(action)] }] },
  });

  const reviewing = await store.create(admin, "birch", stopped({ status: "reviewing" }));
  expect(await store.evidence(admin, "birch", reviewing.id, "E1")).toEqual({ status: "settle" });
  const delivering = await store.create(
    admin,
    "birch",
    stopped({
      status: "stopped",
      delivery: { assignmentId: "a", kind: "invitation", messageId: "m" },
      deliveryAttempt: { id: "attempt" },
    }),
  );
  const completed = await store.create(admin, "birch", {
    state: delivering.state,
    status: "completed",
  });
  await store.create(admin, "birch", { status: "unavailable", state: completed.state });
  await store.create(admin, "birch", { status: "completed", state: initialState() });
  await store.create(admin, "birch", stopped({ status: "stopped" }));
  await store.create(
    admin,
    "birch",
    stopped({
      status: "stopped",
      delivery: { assignmentId: "a", kind: "invitation", messageId: "m" },
    }),
  );
  const active = await store.create(admin, "birch", {
    status: "running",
    state: {
      ...initialState(),
      groups: [{ id: "group", actions: [storedAction({ status: "approved" })] }],
    },
  });

  expect((await store.needingWork()).map(({ id }) => id).sort()).toEqual(
    [active.id, reviewing.id, delivering.id, completed.id].sort(),
  );
});

it("tells only an administrator which running chats of their workspace consent withdrawal ends", async ({
  db,
  store,
  webUrl,
}) => {
  await db
    .insert(memberships)
    .values({ organizationId: "birch", userId: actor.userId, role: "reviewer" });
  await store.setConsent(admin, "birch", true);
  const chat = await store.create(actor, "birch", { status: "running", state: initialState() });
  await store.create(actor, "birch", { status: "completed", state: initialState() });

  // Withdrawal locks the chats it stops, so this probe is a write, as setConsent is.
  const listed = (userId: string, slug: string) =>
    withDatabase(webUrl, (runtime) =>
      writeWorkspace(runtime, userId, slug, async (tx) =>
        (
          await tx.execute<{ id: string }>(sql`select merit_stop_workspace_assistant_turns() as id`)
        ).rows.map((row) => row.id),
      ),
    );

  // A member who is not an administrator learns nothing, even of their own chat.
  expect(await listed(actor.userId, "birch")).toEqual([]);
  // An administrator of another workspace learns nothing about this one.
  await db
    .update(memberships)
    .set({ administration: "administrator" })
    .where(and(eq(memberships.userId, actor.userId), eq(memberships.organizationId, "alder")));
  expect(await listed(actor.userId, workspaceSlug)).toEqual([]);
  // Those calls must not stop the chat. Only the administrator's own withdrawal does.
  expect(await store.read(actor, "birch", chat.id)).toMatchObject({
    status: "running",
    revision: 0,
  });

  await expect(store.setConsent(actor, "birch", false)).rejects.toMatchObject({
    code: "forbidden",
  });
  expect(await store.setConsent(admin, "birch", false)).toEqual({
    enabled: false,
    ending: [chat.id],
  });
  expect(await store.read(actor, "birch", chat.id)).toMatchObject({
    status: "stopped",
    revision: 1,
  });
});

it("records withdrawn consent as a stop and does not resume that turn", async ({ db, store }) => {
  await db
    .insert(memberships)
    .values({ organizationId: "birch", userId: actor.userId, role: "reviewer" });
  await store.setConsent(admin, "birch", true);
  const running = await store.create(actor, "birch", {
    status: "running",
    state: {
      ...initialState(),
      modelAttempt: { id: "attempt", until: 1 },
      deferred: [{ id: "later", name: "invite", input: {}, after: [] }],
      groups: [
        {
          id: "group",
          actions: [
            storedAction({ id: "approved", status: "approved" }),
            storedAction({ id: "accepted", status: "reviewing" }),
            storedAction({ id: "waiting", status: "waiting" }),
            storedAction({ id: "done", status: "succeeded" }),
          ],
        },
      ],
    },
  });
  const delivering = await store.create(actor, "birch", {
    status: "running",
    state: {
      ...initialState(),
      groups: [
        {
          id: "group",
          actions: [
            storedAction({
              id: "sending",
              status: "delivering",
              delivery: { assignmentId: "a", kind: "invitation", messageId: "m" },
              result: { note: "kept" },
            }),
          ],
        },
      ],
    },
  });
  const waiting = await store.create(actor, "birch", {
    status: "awaiting_approval",
    state: {
      ...initialState(),
      groups: [{ id: "group", actions: [storedAction({ id: "pending", status: "waiting" })] }],
    },
  });

  const withdrawn = await store.setConsent(admin, "birch", false);
  expect(withdrawn).toEqual({
    enabled: false,
    ending: [running.id, delivering.id].sort(),
  });

  const stopped = await store.read(actor, "birch", running.id);
  expect(stopped).toMatchObject({
    status: "stopped",
    revision: 1,
    state: {
      deferred: [],
      groups: [
        {
          id: "group",
          actions: [
            { id: "approved", status: "stopped" },
            { id: "accepted", status: "reviewing" },
            { id: "waiting", status: "stopped" },
            { id: "done", status: "succeeded" },
          ],
        },
      ],
    },
  });
  expect(stopped?.state).not.toHaveProperty("modelAttempt");

  const settled = await store.read(actor, "birch", delivering.id);
  expect(settled).toMatchObject({
    status: "stopped",
    revision: 1,
    state: {
      deferred: [],
      groups: [
        {
          actions: [
            {
              id: "sending",
              status: "stopped",
              delivery: { assignmentId: "a", kind: "invitation", messageId: "m" },
              result: { note: "kept", delivery: "unconfirmed" },
            },
          ],
        },
      ],
    },
  });
  const attempt = settled?.state.groups[0]?.actions[0]?.deliveryAttempt;
  expect(typeof attempt?.id).toBe("string");
  expect(attempt?.id).not.toBe("");
  expect(
    (await store.read(actor, "birch", delivering.id))?.state.groups[0]?.actions[0]?.deliveryAttempt,
  ).toEqual(attempt);
  expect(await store.read(actor, "birch", waiting.id)).toMatchObject({
    status: "awaiting_approval",
    revision: 0,
    state: { groups: [{ actions: [{ id: "pending", status: "waiting" }] }] },
  });

  expect(await store.needingWork()).toEqual([]);
  await store.setConsent(admin, "birch", true);
  expect((await store.needingWork()).map(({ id }) => id).sort()).toEqual(
    [running.id, delivering.id].sort(),
  );
  // The next checkpoint folds the consent stop into the action rows. The committed email
  // remains observable while a later turn runs and after it completes.
  const snapshot = await store.read(actor, "birch", delivering.id);
  assert(snapshot);
  const resumed = await store.save(actor, "birch", delivering.id, {
    revision: snapshot.revision,
    checkpoint: {
      status: "completed",
      state: snapshot.state,
    },
  });
  assert(resumed);
  expect(await store.read(actor, "birch", delivering.id)).toEqual(resumed);
  expect((await store.needingWork()).map(({ id }) => id)).toContain(delivering.id);
});

it("keeps a model call's authority only for the caller's running attempt under live consent and membership", async ({
  db,
  store,
}) => {
  await db
    .insert(memberships)
    .values({ organizationId: "birch", userId: actor.userId, role: "reviewer" });
  await store.setConsent(admin, "birch", true);
  const chat = await store.create(actor, "birch", {
    status: "running",
    state: { ...initialState(), modelAttempt: { id: "attempt", until: 1 } },
  });

  const current = (attemptId = "attempt", caller = actor, slug = "birch") =>
    store.hasCurrentModelAttempt(caller, slug, chat.id, attemptId);

  // The store clears the attempt when it stops or invalidates a chat, so each predicate below
  // is isolated by editing one fact directly and leaving the attempt id in place.
  const chats = eq(assistantConversations.id, chat.id);

  expect(await current()).toBe(true);
  expect(await current("other-attempt")).toBe(false);
  expect(await current("attempt", admin)).toBe(false);
  expect(await current("attempt", actor, workspaceSlug)).toBe(false);

  await db.update(assistantConversations).set({ status: "stopped" }).where(chats);
  expect(await current()).toBe(false);
  await db.update(assistantConversations).set({ status: "running" }).where(chats);
  expect(await current()).toBe(true);

  await db.execute(sql`delete from assistant_consents where organization_id = 'birch'`);
  expect(await current()).toBe(false);
  await store.setConsent(admin, "birch", true);
  expect(await current()).toBe(true);

  await db.delete(memberships).where(eq(memberships.userId, actor.userId));
  await db
    .insert(memberships)
    .values({ organizationId: "birch", userId: actor.userId, role: "reviewer" });
  await db
    .update(assistantConversations)
    .set({ status: "running", modelAttemptId: "attempt", modelAttemptUntil: 1 })
    .where(chats);
  expect(await current()).toBe(false);
});

it("settles the latest locked conversation once across concurrent workers", async ({ store }) => {
  await store.setConsent(admin, "birch", true);
  const chat = await store.create(admin, "birch", {
    status: "running",
    state: { ...initialState(), modelAttempt: { id: "live", until: 1 } },
  });
  let settlements = 0;

  const settle = () =>
    store.runLocked(admin, "birch", chat.id, {
      revision: "latest",
      update: async (_tx, current) => {
        if (current.status !== "running") {
          return null;
        }
        settlements++;
        return { status: "completed", state: initialState() };
      },
    });

  const results = await Promise.all([settle(), settle()]);
  expect(results.map((row) => row?.revision)).toEqual([1, 1]);
  expect(settlements).toBe(1);
});

it("preserves the running conversation when stopping it for deletion fails", async ({ store }) => {
  await store.setConsent(admin, "birch", true);
  const chat = await store.create(admin, "birch", {
    status: "running",
    state: { ...initialState(), modelAttempt: { id: "live", until: 1 } },
  });
  await expect(
    store.remove(admin, "birch", chat.id, async () => {
      throw new Error("Could not stop the review.");
    }),
  ).rejects.toThrow("Could not stop the review.");
  expect(await store.read(admin, "birch", chat.id)).toEqual(chat);
});

it("commits one competing worker, rolls back failed commands, and fences stale or deleted work", async ({
  store,
  db,
}) => {
  await store.setConsent(admin, "birch", true);
  const chat = await store.create(admin, "birch", { status: "running", state: initialState() });
  const attempts = await Promise.all(
    [1, 2].map((n) =>
      store.runLocked(admin, "birch", chat.id, {
        revision: 0,
        update: async (tx) => {
          await tx
            .update(appUsers)
            .set({ name: `Committed ${n}` })
            .where(eq(appUsers.id, admin.userId));
          return { status: "running", state: { ...initialState(), steps: n } };
        },
      }),
    ),
  );
  expect(attempts.filter(Boolean)).toHaveLength(1);
  const saved = await store.read(admin, "birch", chat.id);
  expect(saved).toMatchObject({ status: "running", revision: 1 });
  await expect(
    store.runLocked(admin, "birch", chat.id, {
      revision: 1,
      update: async (tx) => {
        await tx.update(appUsers).set({ name: "Rolled back" }).where(eq(appUsers.id, admin.userId));
        throw new Error("abort");
      },
    }),
  ).rejects.toThrow("abort");
  const [user] = await db
    .select({ name: appUsers.name })
    .from(appUsers)
    .where(eq(appUsers.id, admin.userId));
  assert(saved);
  expect([1, 2]).toContain(saved.state.steps);
  expect(user?.name).toBe(`Committed ${saved.state.steps}`);
  expect(await store.read(admin, "birch", chat.id)).toEqual(saved);
  await store.setConsent(admin, "birch", false);
  expect(await store.needingWork()).toEqual([]);
  expect(await store.read(admin, "birch", chat.id)).toMatchObject({
    status: "stopped",
    revision: 2,
  });
  expect(
    await store.runLocked(admin, "birch", chat.id, {
      revision: 2,
      update: async () => {
        throw Error("unexpected work");
      },
    }),
  ).toBeNull();
  expect(
    await store.save(admin, "birch", chat.id, {
      revision: 2,
      checkpoint: { status: "stopped", state: initialState() },
    }),
  ).toMatchObject({ status: "stopped", revision: 3 });
  expect(await store.remove(admin, "birch", chat.id)).toBe(true);
  expect(
    await store.save(admin, "birch", chat.id, {
      revision: 2,
      checkpoint: { status: "stopped", state: initialState() },
    }),
  ).toBeNull();
});

it("resumes authorized unfinished work before the most recent user interaction", async ({
  store,
  database,
}) => {
  const { rows } = await database.client.query<{ now: Date }>(
    "SELECT statement_timestamp() AS now",
  );
  const now = rows[0]!.now.getTime();
  using _clock = vi.spyOn(Date, "now").mockReturnValue(now + 86_400_000);
  await store.setConsent(admin, "birch", true);
  await store.create(admin, "birch");

  const create = (status: "running" | "completed" | "awaiting_approval", minutesAgo: number) =>
    store.create(admin, "birch", {
      status,
      state: {
        ...initialState(),
        lastInteractionAt: new Date(now - minutesAgo * 60_000).toISOString(),
        messages: [{ role: "user", text: "Question" }],
      },
    });

  // An inaccessible unfinished chat must not win the selection or disclose its ID.
  await store.create(admin, "birch", {
    status: "running",
    state: {
      ...initialState(),
      dependencies: [{ kind: "assignment", assignmentId: crypto.randomUUID(), evidence: false }],
    },
  });
  expect(await store.resume(admin, "birch")).toBeNull();
  await create("completed", 61);
  expect(await store.resume(admin, "birch")).toBeNull();
  const withinWindow = await create("completed", 59);
  expect(await store.resume(admin, "birch")).toBe(withinWindow.id);
  const recent = await create("completed", 5);
  await create("completed", 15);
  expect(await store.resume(admin, "birch")).toBe(recent.id);
  const active = await create("awaiting_approval", 180);
  await database.client.query("UPDATE assistant_conversations SET updated_at = $1 WHERE id = $2", [
    new Date(now - 7_200_000).toISOString(),
    active.id,
  ]);
  expect(await store.resume(admin, "birch")).toBe(active.id);
  const running = await create("running", 200);
  expect(await store.resume(admin, "birch")).toBe(running.id);
});

it("pages authorized summaries across timestamp ties without returning the transcript", async ({
  store,
  database,
}) => {
  await store.setConsent(admin, "birch", true);
  const title = "🌿".repeat(80);
  const first = await store.create(admin, "birch", {
    status: "idle",
    state: { ...initialState(), messages: [{ role: "user", text: title + " private details" }] },
  });
  const second = await store.create(admin, "birch");
  const denied = await store.create(admin, "birch", {
    status: "completed",
    state: {
      ...initialState(),
      dependencies: [{ kind: "assignment", assignmentId: crypto.randomUUID(), evidence: false }],
      messages: [{ role: "user", text: "Inaccessible assignment" }],
    },
  });
  const updatedAt = "2026-01-02T03:04:05.123456Z";
  await database.client.query(
    "UPDATE assistant_conversations SET updated_at = $1 WHERE id IN ($2, $3)",
    [updatedAt, first.id, second.id],
  );
  await database.client.query("UPDATE assistant_conversations SET updated_at = $1 WHERE id = $2", [
    "2026-01-02T03:04:05.123457Z",
    denied.id,
  ]);
  const expected = [first, second]
    .map((row) => ({
      id: row.id,
      revision: 0,
      status: "idle",
      updatedAt,
      title: row.id === first.id ? title : null,
      lastInteractionAt: row.id === first.id ? updatedAt : null,
    }))
    .sort((a, b) => (a.id < b.id ? 1 : -1));
  const page = await store.list(admin, "birch", { limit: 1 });
  expect(page.entries).toEqual(expected.slice(0, 1));
  assert.isNotNull(page.next);
  expect(page.next).toEqual({ updatedAt, id: page.entries[0]?.id });
  expect(await store.list(admin, "birch", { after: page.next, limit: 1 })).toEqual({
    entries: expected.slice(1),
    next: null,
  });
  expect(await store.head(admin, "birch", first.id)).toEqual({ revision: 0, status: "idle" });
});

it("rejects fractional model lease deadlines before persisting a claim", async ({ store }) => {
  await store.setConsent(admin, "birch", true);
  const chat = await store.create(admin, "birch");
  await expect(
    store.save(admin, "birch", chat.id, {
      revision: chat.revision,
      checkpoint: {
        status: "running",
        state: { ...initialState(), modelAttempt: { id: "lease", until: 1000.5 } },
      },
    }),
  ).rejects.toMatchObject({ name: "ZodError", issues: [{ path: ["modelAttempt", "until"] }] });
  expect(await store.read(admin, "birch", chat.id)).toEqual(chat);
});

it("returns the persisted action result on create and save", async ({ store }) => {
  await store.setConsent(admin, "birch", true);

  const stateWithResult = (checkedAt: Date) => ({
    ...initialState(),
    groups: [
      { id: "request", actions: [storedAction({ status: "succeeded", result: { checkedAt } })] },
    ],
  });

  const first = new Date("2026-01-01T10:00:00Z");
  const created = await store.create(admin, "birch", {
    status: "completed",
    state: stateWithResult(first),
  });
  expect(created.state.groups[0]?.actions[0]?.result).toEqual({ checkedAt: first.toISOString() });
  expect(await store.read(admin, "birch", created.id)).toStrictEqual(created);

  const second = new Date("2026-01-02T10:00:00Z");
  const saved = await store.save(admin, "birch", created.id, {
    revision: created.revision,
    checkpoint: {
      status: "completed",
      state: stateWithResult(second),
    },
  });
  expect(saved?.state.groups[0]?.actions[0]?.result).toEqual({ checkedAt: second.toISOString() });
  expect(await store.read(admin, "birch", created.id)).toStrictEqual(saved);
});

it("publishes the new access dependencies and action receipts with their conversation revision", async ({
  store,
  runtimeUrl,
}) => {
  await store.setConsent(admin, "birch", true);
  const initial = await store.create(admin, "birch");
  const next = {
    ...initialState(),
    dependencies: [{ kind: "grants" as const }],
    groups: [{ id: "request", actions: [storedAction({ status: "approved" })] }],
  };
  await withDatabase(runtimeUrl, (db) =>
    writeWorkspace(db, admin.userId, "birch", async (tx) => {
      const writer = createAssistantStore((use) => use(tx));
      const saved = await writer.save(admin, "birch", initial.id, {
        revision: 0,
        checkpoint: { status: "running", state: next },
      });
      expect(saved).toMatchObject({ revision: 1 });
      expect(saved?.state).toEqual(next);
      expect(await store.read(admin, "birch", initial.id)).toEqual(initial);
    }),
  );
  expect(await store.read(admin, "birch", initial.id)).toMatchObject({ revision: 1, state: next });
});

it("appends evidence without rewriting earlier observations or growing the parent transcript", async ({
  store,
  database,
}) => {
  await store.setConsent(admin, "birch", true);
  const state = initialState();
  const citation = { kind: "case", recordId: "case", version: "1", label: "Case" };
  state.messages.push({ role: "user", text: "What is new?" });
  recordReceipt(
    state,
    "inspect",
    {},
    {
      result: { status: "ok", text: "first" },
      citations: [citation],
      dependencies: [],
    },
  );
  const chat = await store.create(admin, "birch", { state, status: "idle" });

  const firstRows = () =>
    database.client.query(
      `select 'message' as kind, position, xmin::text from assistant_messages
     where conversation_id = $1 and position < 2
     union all select 'source', position, xmin::text from assistant_sources
     where conversation_id = $1 and position = 0 order by kind, position`,
      [chat.id],
    );

  const initialRows = (await firstRows()).rows;
  expect(initialRows).toHaveLength(3);
  const saved = await store.runLocked(admin, "birch", chat.id, {
    revision: chat.revision,
    update: async (_tx, current) => {
      recordReceipt(
        current.state,
        "reinspect",
        {},
        {
          result: { status: "ok", text: "second" },
          citations: [citation, { ...citation, version: "2" }],
          dependencies: [],
        },
      );
      return { status: "completed", state: current.state };
    },
  });
  assert(saved);
  expect(await store.read(admin, "birch", chat.id)).toStrictEqual(saved);
  expect(saved.state.messages[2]).toMatchObject({
    role: "tool",
    name: "reinspect",
    citations: [{ key: "E1" }, { key: "E2" }],
  });
  expect(savedEvidence(saved.state, "E1")?.observations.map((item) => item.name)).toEqual([
    "inspect",
    "reinspect",
  ]);
  expect((await firstRows()).rows).toEqual(initialRows);
  const header = await database.client.query<{ state: unknown }>(
    "select state from assistant_conversations where id = $1",
    [chat.id],
  );
  expect(header.rows[0]?.state).not.toHaveProperty("messages");
  expect(header.rows[0]?.state).not.toHaveProperty("sources");
  await expect(
    store.save(admin, "birch", chat.id, {
      revision: saved.revision,
      checkpoint: {
        status: saved.status,
        state: { ...saved.state, messages: saved.state.messages.slice(1) },
      },
    }),
  ).rejects.toThrow("append");
  expect(await store.read(admin, "birch", chat.id)).toStrictEqual(saved);
  expect(await store.remove(admin, "birch", chat.id)).toBe(true);
  expect((await firstRows()).rows).toEqual([]);
});

const testCitation = { kind: "case", recordId: "A", version: "2", label: "Case" };

const citedHistory = () => {
  const state = initialState();
  for (const [position, name] of [
    "inspect",
    "unrelated",
    "read_observation",
    "inspect_again",
  ].entries()) {
    recordReceipt(
      state,
      name,
      { position },
      {
        result: { status: "ok", text: name },
        dependencies: [],
        citations: name === "unrelated" ? [] : [testCitation, testCitation],
      },
    );
  }
  return state;
};

it("retrieves only the requested citation's observations in order", async ({ store, database }) => {
  await store.setConsent(admin, "birch", true);
  const state = citedHistory();
  const chat = await store.create(admin, "birch", { state, status: "idle" });
  // A full checkpoint read would fail schema validation on this unrelated tool body.
  await database.client.query(
    "UPDATE assistant_messages SET observation = $1 WHERE conversation_id = $2 AND position = 1",
    [JSON.stringify({ input: [], result: null }), chat.id],
  );
  expect(await store.evidence(admin, "birch", chat.id, "E1")).toEqual({
    status: "ready",
    evidence: savedEvidence(state, "E1"),
  });
  expect(await store.evidence(admin, "birch", chat.id, "E9")).toEqual({
    status: "ready",
    evidence: null,
  });
  expect(await store.evidence(actor, "birch", chat.id, "E1")).toEqual({
    status: "ready",
    evidence: null,
  });
});

it("resolves worker occurrences across committed and pending receipts", async ({
  store,
  runtimeUrl,
}) => {
  await store.setConsent(admin, "birch", true);
  const state = citedHistory();
  const chat = await store.create(admin, "birch", { state, status: "idle" });

  const lookup = (occurrence: number) => ({
    observation: "E1",
    occurrence,
    section: "result",
    cursor: 0,
  });

  const appended = initialState();
  recordReceipt(
    appended,
    "read_observation",
    {},
    { result: { status: "ok" }, dependencies: [], citations: [testCitation] },
  );
  recordReceipt(
    appended,
    "new_inspection",
    {},
    { result: { status: "ok" }, dependencies: [], citations: [testCitation] },
  );
  await withDatabase(runtimeUrl, (db) =>
    readWorkspace(db, admin.userId, "birch", async (tx) => {
      for (const occurrence of [0, 1, 2, 3]) {
        expect(
          await readWorkerObservation(
            tx,
            chat.id,
            appended.messages,
            { total: state.messages.length, positions: [], turns: 0 },
            lookup(occurrence),
          ),
        ).toEqual(
          readObservation([...chat.state.messages, ...appended.messages], lookup(occurrence)),
        );
      }
    }),
  );
});

it("permanently withholds evidence after an assignment dependency fails", async ({
  store,
  database,
}) => {
  await store.setConsent(admin, "birch", true);
  const chat = await store.create(admin, "birch", { state: citedHistory(), status: "idle" });
  // Model a dependency which current authority denies even before an invalidation trigger has run.
  await database.client.query(
    "INSERT INTO assistant_dependencies (conversation_id,position,kind,assignment_id,evidence) VALUES ($1,0,'assignment',$2,false)",
    [chat.id, crypto.randomUUID()],
  );
  expect(await store.evidence(admin, "birch", chat.id, "E1")).toEqual({
    status: "ready",
    evidence: null,
  });
  await database.client.query("DELETE FROM assistant_dependencies WHERE conversation_id = $1", [
    chat.id,
  ]);
  expect(await store.head(admin, "birch", chat.id)).toEqual({ status: "unavailable", revision: 1 });
  expect(await store.evidence(admin, "birch", chat.id, "E1")).toEqual({
    status: "ready",
    evidence: null,
  });
});

it("reads bounded worker history, projects public progress, and reopens original evidence by stable position", async ({
  store,
}) => {
  await store.setConsent(admin, "birch", true);
  const state = initialState();
  const citation = { kind: "case", recordId: "case", version: "original", label: "Case" };
  state.messages.push({ role: "user", text: "First turn" });
  const result = { status: "ok", description: "original observation" };
  recordReceipt(
    state,
    "inspect",
    { key: "secret input" },
    { result, citations: [citation], dependencies: [] },
  );
  for (let i = 0; i < 9; i++) {
    recordReceipt(
      state,
      "save",
      {},
      { result: { status: "ok", phase: "execution" }, citations: [], dependencies: [] },
    );
  }
  for (let i = 0; i < 150; i++) {
    recordReceipt(
      state,
      "investigate",
      {},
      { result: { status: "ok" }, citations: [], dependencies: [] },
    );
  }
  state.messages.push({ role: "user", text: "Follow up" });
  const chat = await store.create(admin, "birch", { state, status: "running" });
  const overview = await store.read(admin, "birch", chat.id, "public");
  expect(overview?.state.messages[1]).toMatchObject({
    name: "inspect",
    input: {},
    result: { status: "ok" },
    citations: [{ key: "E1" }],
  });
  expect(overview?.state.messages[1]).not.toHaveProperty("result.description");

  const saved = await store.runLocked(admin, "birch", chat.id, {
    revision: chat.revision,
    update: async (tx, current) => {
      const working = current.state;
      const window = working.historyWindow;
      assert(window);
      expect(window).toMatchObject({ total: 162, turns: 2 });
      expect(window.positions).toEqual([
        ...Array.from({ length: 8 }, (_, i) => i + 3),
        ...Array.from({ length: 128 }, (_, i) => i + 34),
      ]);
      const provider = selectModelHistory(
        working.messages,
        (item, position) => [{ item, position }],
        window,
      );
      expect(provider.shortened).toBe(true);
      expect(provider.entries[0]?.position).toBe(3);

      const lookup = (observation: string | number, occurrence = 0) => ({
        observation,
        occurrence,
        section: "result",
        cursor: 0,
      });

      for (const key of [1, "E1"]) {
        expect(
          await readWorkerObservation(tx, chat.id, working.messages, window, lookup(key)),
        ).toEqual(readObservation(state.messages, lookup(key)));
      }
      const next = {
        result: { status: "ok", description: "new" },
        citations: [citation],
        dependencies: [],
      };
      recordReceipt(working, "inspect_again", {}, next);
      const first = await readWorkerObservation(
        tx,
        chat.id,
        working.messages,
        window,
        lookup("E1"),
      );
      const second = await readWorkerObservation(
        tx,
        chat.id,
        working.messages,
        window,
        lookup("E1", 1),
      );
      expect(first.result).toMatchObject({ observation: 1, nextOccurrence: 1 });
      expect(second.result).toMatchObject({
        observation: 162,
        nextOccurrence: null,
        text: JSON.stringify(next.result),
      });
      for (let i = 0; i < 128; i++) {
        recordReceipt(
          working,
          "follow_up",
          {},
          { result: { status: "ok" }, dependencies: [], citations: [] },
        );
      }
      return { status: "completed", state: working };
    },
    view: "worker",
  });
  expect(saved?.state.historyWindow).toMatchObject({ total: 291, turns: 2 });
  const resumed = await store.read(admin, "birch", chat.id, "worker");
  expect(resumed?.state.historyWindow?.positions).toEqual([
    ...Array.from({ length: 8 }, (_, i) => i + 3),
    ...Array.from({ length: 130 }, (_, i) => i + 161),
  ]);
  const all = await store.read(admin, "birch", chat.id);
  expect(all?.state.messages[1]).toEqual(chat.state.messages[1]);
  expect(all?.state.messages[162]).toMatchObject({
    name: "inspect_again",
    result: { description: "new" },
  });
});

it("retains a stopped write retry in the worker projection", async ({ store }) => {
  await store.setConsent(admin, "birch", true);
  const retry = storedAction({ status: "approved", returnToStopped: true });
  const chat = await store.create(admin, "birch", {
    state: { ...initialState(), groups: [{ id: "retry", actions: [retry] }] },
    status: "running",
  });

  expect(await store.read(admin, "birch", chat.id, "worker")).toMatchObject({
    state: { groups: [{ id: "retry", actions: [retry] }] },
  });
});

it("keeps historical action bodies out of worker reads and intact through a neighboring action change", async ({
  store,
  database,
}) => {
  await store.setConsent(admin, "birch", true);
  const body = "Original submission text. ".repeat(6000);
  const completed = storedAction({
    status: "succeeded",
    result: { status: "ok", body },
    preview: { ...preview, input: { body }, effects: [body] },
  });
  const neighbor = storedAction({ status: "approved" });
  const chat = await store.create(admin, "birch", {
    state: { ...initialState(), groups: [{ id: "batch", actions: [completed, neighbor] }] },
    status: "running",
  });

  const originalVersion = async () =>
    (
      await database.client.query<{ version: string }>(
        "select xmin::text as version from assistant_actions where conversation_id=$1 and group_position=0 and position=0",
        [chat.id],
      )
    ).rows[0]?.version;

  const before = await originalVersion();
  expect(before).toBeTypeOf("string");
  const saved = await store.runLocked(admin, "birch", chat.id, {
    revision: chat.revision,
    update: async (_tx, current) => {
      const group = current.state.groups[0];
      assert(group);
      expect(JSON.stringify(group)).not.toContain("Original submission text.");
      expect(group.actions.map((a) => a.id)).toEqual([neighbor.id]);
      expect(group).toMatchObject({
        settled: [{ id: completed.id, status: "succeeded", position: 0 }],
      });
      const action = group.actions[0];
      assert(action);
      action.status = "succeeded";
      action.result = { status: "ok", confirmed: true };
      return { status: "completed", state: current.state };
    },
    view: "worker",
  });
  expect(saved?.status).toBe("completed");
  expect(await originalVersion()).toBe(before);
  for (const view of ["full", "public"] as const) {
    const group = (await store.read(admin, "birch", chat.id, view))?.state.groups[0];
    expect(group?.actions[0]).toStrictEqual(chat.state.groups[0]?.actions[0]);
    expect(group?.actions[1]).toMatchObject({
      id: neighbor.id,
      status: "succeeded",
      result: { confirmed: true },
    });
  }
});

it.for([
  { label: "missing fields", body: {} },
  { label: "invalid field types", body: { input: [], result: null } },
])("rejects a cited observation with $label", async ({ body }, { store, database }) => {
  await store.setConsent(admin, "birch", true);
  const state = initialState();
  recordReceipt(
    state,
    "inspect",
    {},
    {
      result: { status: "ok" },
      dependencies: [],
      citations: [{ kind: "case", recordId: "A", version: "2", label: "Case" }],
    },
  );
  const chat = await store.create(admin, "birch", { state, status: "idle" });
  await database.client.query(
    "UPDATE assistant_messages SET observation = $1 WHERE conversation_id = $2 AND position = 0",
    [JSON.stringify(body), chat.id],
  );
  await expect(store.evidence(admin, "birch", chat.id, "E1")).rejects.toMatchObject({
    name: "ZodError",
  });
});
