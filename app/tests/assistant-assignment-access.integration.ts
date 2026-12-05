import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { assert, expect, vi } from "vite-plus/test";

import { initialState, recordReceipt } from "@merit/assistant/domain";
import { createAssistantStore } from "@merit/assistant/server/store";
import { withDatabase, type DatabaseRunner } from "@merit/db";
import { actor as manager, workspaceSlug } from "@merit/organizations/testing/workspace";
import { createInlineReviewerService } from "@merit/reviews/testing";
import { reviewerTest, sam as reviewer } from "@merit/reviews/testing/reviewer";

const reviews = (database: DatabaseRunner) =>
  createInlineReviewerService({
    database,
    send: async () => {},
    reviewerUrl: (_slug, id) => id,
    managerUrl: (_slug, id) => id,
  });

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

    const manage = (action: "cancel" | "reinstate" | "clear_conflict", expectedRevision: number) =>
      service.manage(manager, {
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

    return { store, chat, manage, respond, service, assignmentId };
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
  database,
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
        await vi.waitFor(async () => {
          const waiting = await database.client.query<{ blocked: boolean }>(
            "select exists(select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))) as blocked",
            [pid],
          );
          expect(waiting.rows[0]?.blocked).toBe(true);
        });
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
