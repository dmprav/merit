import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { assert, expect, vi } from "vite-plus/test";

import { createAssistantCatalog } from "@merit/assistant-ai";
import { initialState, newAction, recordReceipt } from "@merit/assistant/domain";
import type { AssistantDecision } from "@merit/assistant/model";
import { createAssistantTurns, type AssistantRuntimeCatalog } from "@merit/assistant/server";
import { bindAssistantTurnStore, createAssistantStore } from "@merit/assistant/server/store";
import type { AssistantReceipt } from "@merit/assistant/tools";
import { withDatabase, type Database, type DatabaseRunner } from "@merit/db";
import type { Actor } from "@merit/identity";
import { actor as manager, workspaceSlug } from "@merit/organizations/testing/workspace";
import { writeWorkspace } from "@merit/organizations/transactions";
import { createInlineReviewerService } from "@merit/reviews/testing";
import { reviewerTest, sam as reviewer } from "@merit/reviews/testing/reviewer";

import { createToolOperations } from "../src/server/services.server";

const reviews = (database: DatabaseRunner) =>
  createInlineReviewerService({
    database,
    send: async () => {},
    reviewerUrl: (_slug, id) => id,
    managerUrl: (_slug, id) => id,
  });

const assistantTurns = (
  run: DatabaseRunner,
  store: ReturnType<typeof createAssistantStore>,
  call: Extract<AssistantDecision, { kind: "calls" }>["calls"][number],
  afterRead?: (tx: Database, receipt: AssistantReceipt) => Promise<void>,
) => {
  const catalog = (actor: Actor, workspace: string, tx?: Database): AssistantRuntimeCatalog => {
    const operations = createToolOperations(
      { database: tx ? (operation) => operation(tx) : run, startReviewerMessage: async () => true },
      { linkBase: "https://merit.test", deferReviewerDelivery: true },
    );
    const tools = createAssistantCatalog(actor, workspace, {
      ...operations,
      readWorkspace: operations.organizations.readWorkspace,
    });
    return {
      ...tools,
      read: async (name, input) => {
        const receipt = await tools.read(name, input);
        if (tx && afterRead) {
          await afterRead(tx, receipt);
        }
        return receipt;
      },
      deliver: vi.fn(),
      retryDelivery: vi.fn(),
    };
  };

  return createAssistantTurns({
    store: bindAssistantTurnStore({ store, catalog }),
    model: async () => ({ kind: "calls", calls: [call] }),
    catalog,
  });
};

const it = reviewerTest.extend(
  "scenario",
  async ({ database, runtimeUrl, reviewerScenario: { address, assignmentId } }) => {
    await database.client.query(
      "UPDATE memberships SET administration = 'owner' WHERE organization_id = $1 AND user_id = $2",
      [workspaceSlug, manager.userId],
    );

    const run: DatabaseRunner = (operation) => withDatabase(runtimeUrl, operation);

    const store = createAssistantStore(run);
    await store.setConsent(manager, workspaceSlug, true);
    const service = reviews(run);

    const chat = (evidence: boolean) =>
      store.create(reviewer, workspaceSlug, {
        status: "awaiting_approval",
        state: {
          ...initialState(),
          dependencies: [{ kind: "assignment", assignmentId, active: true, evidence }],
        },
      });

    const manage = (
      action: "cancel" | "reinstate" | "clear_conflict",
      expectedRevision: number,
      runner: DatabaseRunner = run,
    ) =>
      reviews(runner).manage(manager, {
        ...address,
        assignmentId,
        action,
        expectedRevision,
        commandId: randomUUID(),
        note: "Participation reviewed by the manager",
      });

    const respond = (
      action: "accept" | "report_conflict",
      expectedRevision: number,
      runner: DatabaseRunner = run,
    ) =>
      reviews(runner).respond(reviewer, {
        workspaceSlug,
        assignmentId,
        action,
        expectedRevision,
        commandId: randomUUID(),
        note: action === "report_conflict" ? "I work with the applicant" : "",
      });

    const waitForBlocked = (pid: number) =>
      vi.waitFor(
        async () => {
          const waiting = await database.client.query<{ blocked: boolean }>(
            `select exists(select 1 from pg_locks where not granted
             and $1 = any(pg_blocking_pids(pid))) as blocked`,
            [pid],
          );
          expect(waiting.rows[0]?.blocked, `expected a session blocked by backend ${pid}`).toBe(
            true,
          );
        },
        { timeout: 2500 },
      );

    const cancelWhileWaiting = async <T>(step: () => Promise<T>) => {
      let pending: Promise<T> | undefined;
      try {
        await run((db) =>
          writeWorkspace(db, manager.userId, workspaceSlug, async (tx) => {
            // Start with just the workspace lock so a waiter cannot be blocked on the chat or assignment.
            const held = await tx.execute<{ pid: number }>(
              sql`select pg_backend_pid() as pid from organizations where id = ${workspaceSlug} for share`,
            );
            const pid = held.rows[0]?.pid;
            assert(pid);
            pending = step();
            void pending.catch(() => undefined);
            await waitForBlocked(pid);
            expect(await manage("cancel", 0, (operation) => operation(tx))).toMatchObject({
              status: "ok",
              value: { status: "cancelled" },
            });
          }),
        );
      } finally {
        await Promise.allSettled([pending]);
      }
      return pending;
    };

    return {
      run,
      store,
      chat,
      manage,
      respond,
      service,
      assignmentId,
      waitForBlocked,
      cancelWhileWaiting,
    };
  },
);

it("preserves an invitation chat when the reviewer accepts", async ({ scenario: s }) => {
  const chat = await s.chat(false);
  expect((await s.store.list(reviewer, workspaceSlug)).entries.map((row) => row.id)).toEqual([
    chat.id,
  ]);
  expect(await s.respond("accept", 0)).toMatchObject({
    status: "ok",
    value: { status: "accepted" },
  });
  expect(await s.store.read(reviewer, workspaceSlug, chat.id)).toEqual(chat);
});

it("requires current evidence access before including an assignment chat in a summary page", async ({
  scenario: s,
}) => {
  const permitted = await s.chat(false);
  const needsEvidence = await s.chat(true);
  expect(
    (await s.store.list(reviewer, workspaceSlug, { limit: 1 })).entries.map((row) => row.id),
  ).toEqual([permitted.id]);
  expect(await s.respond("accept", 0)).toMatchObject({ status: "ok" });
  expect((await s.store.list(reviewer, workspaceSlug)).entries.map((row) => row.id).sort()).toEqual(
    [permitted.id, needsEvidence.id].sort(),
  );
});

it("closes an invitation chat even when the invitation is reinstated before reopening", async ({
  scenario: s,
}) => {
  const chat = await s.chat(false);
  expect(await s.manage("cancel", 0)).toMatchObject({
    status: "ok",
    value: { status: "cancelled" },
  });
  expect(await s.manage("reinstate", 1)).toMatchObject({
    status: "ok",
    value: { status: "invited" },
  });
  expect(await s.store.read(reviewer, workspaceSlug, chat.id)).toMatchObject({
    status: "unavailable",
  });
  expect(await s.store.list(reviewer, workspaceSlug)).toEqual({ entries: [], next: null });
});

it("invalidates assignment history chats when ended-round access is revoked", async ({
  database,
  reviewerScenario: { address },
  scenario: s,
}) => {
  expect(await s.respond("accept", 0)).toMatchObject({ status: "ok" });
  const chat = await s.store.create(reviewer, workspaceSlug, {
    status: "awaiting_approval",
    state: {
      ...initialState(),
      dependencies: [{ kind: "assignment", assignmentId: s.assignmentId, evidence: false }],
    },
  });
  await database.client.query(
    `UPDATE funding_rounds SET ended_at = now()
     WHERE id = (SELECT round_id FROM application_cases WHERE id = $1)`,
    [address.publicId],
  );

  await database.client.query(
    "UPDATE review_assignments SET access_revoked_at = now() WHERE id = $1",
    [s.assignmentId],
  );

  const { rows } = await database.client.query(
    "SELECT status, revision FROM assistant_conversations WHERE id = $1",
    [chat.id],
  );
  expect(rows).toEqual([{ status: "unavailable", revision: chat.revision + 1 }]);
});

it("keeps an evidence chat unavailable after a conflict is cleared and the reviewer accepts again", async ({
  scenario: s,
}) => {
  expect(await s.respond("accept", 0)).toMatchObject({ status: "ok" });
  const chat = await s.chat(true);
  expect(await s.respond("report_conflict", 1)).toMatchObject({
    status: "ok",
    value: { status: "conflict" },
  });
  expect(await s.manage("clear_conflict", 2)).toMatchObject({
    status: "ok",
    value: { status: "invited" },
  });
  expect(await s.respond("accept", 3)).toMatchObject({
    status: "ok",
    value: { status: "accepted" },
  });
  expect(await s.store.read(reviewer, workspaceSlug, chat.id)).toMatchObject({
    status: "unavailable",
  });
});

it("invalidates the chat when revocation races its first saved assignment dependency", async ({
  scenario: s,
}) => {
  const chat = await s.store.create(reviewer, workspaceSlug);
  let cancellation: ReturnType<typeof s.manage> | undefined;
  try {
    await s.store.runLocked(reviewer, workspaceSlug, chat.id, {
      revision: chat.revision,
      update: async (tx, current) => {
        const session = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
        const pid = session.rows[0]?.pid;
        assert(pid);
        cancellation = s.manage("cancel", 0);
        // The manager has started revoking this assignment while the first receipt is still private.
        await s.waitForBlocked(pid);
        return {
          status: "completed",
          state: {
            ...current.state,
            dependencies: [
              { kind: "assignment", assignmentId: s.assignmentId, active: true, evidence: false },
            ],
          },
        };
      },
      intent: "workspace",
    });
  } finally {
    expect(await cancellation).toMatchObject({ status: "ok" });
  }
  expect(await s.manage("reinstate", 1)).toMatchObject({ status: "ok" });
  expect(await s.store.read(reviewer, workspaceSlug, chat.id)).toMatchObject({
    status: "unavailable",
  });
});

it("invalidates a chat after a worker step saves its first assignment evidence", async ({
  scenario: s,
}) => {
  expect(await s.respond("accept", 0)).toMatchObject({ status: "ok" });
  const chat = await s.store.create(reviewer, workspaceSlug);
  const address = [reviewer, workspaceSlug, chat.id] as const;
  const read = { name: "get_reviewer_assignment", input: { assignmentId: s.assignmentId } };
  const dependency = {
    kind: "assignment",
    assignmentId: s.assignmentId,
    active: true,
    evidence: true,
  };
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const received = vi.fn<(pid: number) => void>();
  const turns = assistantTurns(s.run, s.store, read, async (tx, receipt) => {
    expect(receipt.result.status).toBe("ok");
    expect(receipt.dependencies).toContainEqual(dependency);
    const session = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
    const pid = session.rows[0]?.pid;
    assert(pid);
    received(pid);
    await held;
  });
  await turns.start(...address, { message: `Read assignment ${s.assignmentId}` });
  const step = turns.advance(...address);
  void step.catch(() => undefined);
  let cancellation: ReturnType<typeof s.manage> | undefined;
  try {
    await vi.waitFor(() => expect(received).toHaveBeenCalled(), { timeout: 2500 });
    const pid = received.mock.calls[0]?.[0];
    assert(pid);
    cancellation = s.manage("cancel", 1);
    void cancellation.catch(() => undefined);
    await s.waitForBlocked(pid);
  } finally {
    release();
    await Promise.allSettled([step, cancellation]);
  }

  expect(await step).toBe("progressed");
  expect(await cancellation).toMatchObject({ status: "ok", value: { status: "cancelled" } });
  expect(await s.manage("reinstate", 2)).toMatchObject({ status: "ok" });
  const saved = await s.store.read(...address);
  expect(saved?.status).toBe("unavailable");
  expect(saved?.state.dependencies).toContainEqual(dependency);
  expect(await turns.open(...address)).toBeNull();
});

const acceptAssignment = (assignmentId: string) => ({
  name: "respond_to_review",
  input: { assignmentId, action: "accept", expectedRevision: 0, commandId: randomUUID(), note: "" },
});

it("waits for revocation before executing the approved assignment response", async ({
  scenario: s,
}) => {
  const call = acceptAssignment(s.assignmentId);
  const turns = assistantTurns(s.run, s.store, call);
  const chat = await turns.create(reviewer, workspaceSlug);
  const address = [reviewer, workspaceSlug, chat.id] as const;
  await turns.start(...address, { message: "Accept my review assignment" });
  expect(await turns.advance(...address)).toBe("progressed");
  const group = (await turns.open(...address))?.groups[0];
  const action = group?.actions[0];
  assert(group && action);
  expect(
    await turns.approve(...address, { previewId: group.id, actionIds: [action.id] }),
  ).toMatchObject({ status: "running" });

  expect(await s.cancelWhileWaiting(() => turns.advance(...address))).toBe("waiting");
  expect(await turns.open(...address)).toBeNull();
  expect(await s.store.read(...address)).toMatchObject({
    status: "unavailable",
    state: { groups: [{ actions: [{ status: "approved" }] }] },
  });
  expect(
    await s.service.read(reviewer, { workspaceSlug, assignmentId: s.assignmentId }),
  ).toMatchObject({ status: "ok", value: { assignment: { status: "cancelled", revision: 1 } } });
});

it("waits for revocation before retrying an assignment response preview", async ({
  scenario: s,
}) => {
  const call = acceptAssignment(s.assignmentId);
  const turns = assistantTurns(s.run, s.store, call);
  const preview = { ...call, targets: [], effects: [] };
  const action = { ...newAction(preview), status: "failed" as const, retry: preview };
  const group = { id: randomUUID(), actions: [action] };
  const chat = await s.store.create(reviewer, workspaceSlug, {
    status: "completed",
    state: {
      ...initialState(),
      groups: [group],
      dependencies: [
        { kind: "assignment", assignmentId: s.assignmentId, active: true, evidence: false },
      ],
    },
  });
  const address = [reviewer, workspaceSlug, chat.id] as const;

  const retry = () => turns.retry(...address, { previewId: group.id, actionId: action.id });

  expect(await turns.open(...address)).toMatchObject({
    status: "completed",
    groups: [{ actions: [{ status: "failed", canRetry: true }] }],
  });

  expect(await s.cancelWhileWaiting(retry)).toBeNull();
  expect(await turns.open(...address)).toBeNull();
  const saved = await s.store.read(...address);
  expect(saved?.status).toBe("unavailable");
  expect(saved?.state.groups).toEqual([group]);
});

it("commits an authorized conflict report while closing the chat that used assignment evidence", async ({
  scenario: s,
}) => {
  expect(await s.respond("accept", 0)).toMatchObject({ status: "ok" });
  const chat = await s.chat(true);
  const saved = await s.store.runLocked(reviewer, workspaceSlug, chat.id, {
    revision: chat.revision,
    update: async (tx, current) => {
      const report = await s.respond("report_conflict", 1, (operation) => operation(tx));
      assert(report.status === "ok");
      const result = { status: report.status, phase: "execution" };
      const input = { assignmentId: s.assignmentId, action: "report_conflict" };
      recordReceipt(current.state, "respond_to_review", input, {
        result,
        citations: [],
        dependencies: [],
      });
      current.state.groups.push({
        id: "approved-group",
        actions: [
          {
            id: "conflict",
            status: "succeeded",
            result,
            preview: { name: "respond_to_review", input, targets: [], effects: [] },
          },
        ],
      });
      return { status: "completed", state: current.state };
    },
  });
  expect(saved).toMatchObject({
    status: "unavailable",
    state: {
      messages: [{ role: "tool", name: "respond_to_review", result: { status: "ok" } }],
      groups: [{ actions: [{ id: "conflict", status: "succeeded" }] }],
    },
  });
  expect(await s.store.read(reviewer, workspaceSlug, chat.id)).toEqual(saved);
  expect(
    await s.service.read(reviewer, { workspaceSlug, assignmentId: s.assignmentId }),
  ).toMatchObject({
    status: "ok",
    value: { assignment: { status: "conflict", revision: 2 } },
  });
  expect(await s.manage("clear_conflict", 2)).toMatchObject({ status: "ok" });
  expect(await s.respond("accept", 3)).toMatchObject({ status: "ok" });
  expect((await s.store.list(reviewer, workspaceSlug)).entries).toEqual([]);
  expect(await s.store.read(reviewer, workspaceSlug, chat.id)).toEqual(saved);
});
