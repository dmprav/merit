import { sql } from "drizzle-orm";
import { assert, expect, vi } from "vite-plus/test";

import { conversationState } from "@merit/assistant/domain";
import { createAssistantTurns, type AssistantRuntimeCatalog } from "@merit/assistant/server";
import { bindAssistantTurnStore, createAssistantStore } from "@merit/assistant/server/store";
import { withDatabase, type Database } from "@merit/db";
import type { Actor } from "@merit/identity";
import { workspaceTest as it } from "@merit/organizations/testing/workspace";

it("rolls back the catalog write and saves its business rejection on the approved action", async ({
  database,
}) => {
  const runtime = await database.createRuntimeConnection();
  const store = createAssistantStore((operation) => withDatabase(runtime, operation));
  const actor = { userId: "birch-manager" };
  const workspace = "birch";
  await store.setConsent(actor, workspace, true);
  const original = "Birch manager";
  const marker = "Proposed name";
  const preview = {
    name: "rename",
    input: { name: marker },
    targets: [],
    effects: ["Rename the manager"],
  };
  const rejected = { status: "invalid", reason: "Name already in use" };
  const citation = {
    kind: "organization",
    recordId: workspace,
    version: "1",
    label: "Birch Foundation",
  };

  const catalog = (_actor: Actor, _workspace: string, tx?: Database): AssistantRuntimeCatalog => ({
    list: async () => [{ name: preview.name, write: true, description: "Rename", inputSchema: {} }],
    permits: async () => true,
    preview: async () => ({ preview, result: { status: "ok" }, citations: [], dependencies: [] }),
    execute: async () => {
      assert.isDefined(tx);
      const changed = await tx.execute(
        sql`update app_users set name = ${marker} where id = ${actor.userId} and name = ${original} returning name`,
      );
      expect(changed.rows).toEqual([{ name: marker }]);
      return {
        kind: "failed",
        result: rejected,
        citations: [citation],
        dependencies: [{ kind: "membership" }],
      };
    },
    read: vi.fn(),
    deliver: vi.fn(),
    retryDelivery: vi.fn(),
    readReviewOutcome: vi.fn(),
    cancelReviewOutcome: vi.fn(),
  });

  const turns = createAssistantTurns({
    store: bindAssistantTurnStore({ store, catalog }),
    model: async () => ({ kind: "calls", calls: [{ name: preview.name, input: preview.input }] }),
    catalog,
  });
  const chat = await turns.create(actor, workspace);
  const address = [actor, workspace, chat.id] as const;
  await turns.start(...address, { message: "Rename the manager." });
  await turns.advance(...address);
  const group = (await turns.open(...address))?.groups[0];
  assert.isDefined(group);
  await turns.approve(...address, {
    previewId: group.id,
    actionIds: group.actions.map((action) => action.id),
  });
  await turns.advance(...address);

  const saved = await turns.open(...address);
  expect(saved?.groups[0]?.actions[0]).toMatchObject({ status: "failed", result: rejected });
  const stored = await store.read(...address);
  const { messages, sources, dependencies } = conversationState.parse(stored?.state);
  const source = { ...citation, key: "E1" };
  expect(dependencies).toContainEqual({ kind: "membership" });
  expect(sources).toContainEqual(source);
  expect(messages.at(-1)).toMatchObject({
    role: "tool",
    name: preview.name,
    result: { ...rejected, phase: "execution" },
    citations: [source],
  });
  const committed = await database.client.query("select name from app_users where id = $1", [
    actor.userId,
  ]);
  expect(committed.rows).toEqual([{ name: original }]);
});
