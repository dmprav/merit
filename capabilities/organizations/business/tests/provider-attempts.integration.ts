import { eq, sql } from "drizzle-orm";
import { expect } from "vite-plus/test";

import { withDatabase, type DatabaseRunner } from "@merit/db";

import type { ProviderAttemptIdentity } from "../src/domain/provider-attempt";
import { createAssistantStore } from "../src/server/assistant";
import {
  prepareProviderAttempt,
  settleProviderAttempt,
} from "../src/server/persistence/commands/provider-attempts";
import { memberships, organizations } from "../src/server/persistence/membership-schema";
import { aiProviderAttempts } from "../src/server/persistence/provider-attempt-schema";
import { writeWorkspace } from "../src/server/persistence/tenant";
import { actor, workspaceTest } from "./workspace-test";

const admin = { userId: "birch-manager" };
const it = workspaceTest
  .extend("runtime", { scope: "file" }, async ({ database }) => {
    const url = await database.createRuntimeConnection();

    const run: DatabaseRunner = (op) => withDatabase(url, op);

    return run;
  })
  .extend("identity", async ({ runtime }) => {
    const store = createAssistantStore(runtime);
    await store.setConsent(admin, "birch", true);
    const chat = await store.create(admin, "birch", { status: "running", state: {} });
    return {
      feature: "assistant",
      attemptId: crypto.randomUUID(),
      organizationId: "birch",
      conversationId: chat.id,
      turnNumber: 1,
      requestedModel: "gpt-4.1",
    } satisfies ProviderAttemptIdentity;
  });

const prepare = (runtime: DatabaseRunner, identity: ProviderAttemptIdentity) =>
  runtime((db) =>
    writeWorkspace(db, admin.userId, "birch", (tx) => prepareProviderAttempt(tx, identity)),
  );

it("records unknown usage until the worker settles and keeps its first outcome after access ends", async ({
  db,
  runtime,
  identity,
}) => {
  await prepare(runtime, identity);

  const rows = () => db.select().from(aiProviderAttempts);

  expect(await rows()).toMatchObject([
    { ...identity, provider: "openai", outcome: null, completedAt: null, inputTokens: null },
  ]);
  await expect(prepare(runtime, identity)).rejects.toMatchObject({ cause: { code: "23505" } });

  await createAssistantStore(runtime).remove(admin, "birch", identity.conversationId);
  await db.delete(memberships).where(eq(memberships.userId, admin.userId));
  await settleProviderAttempt(
    runtime,
    { ...identity, organizationId: "alder" },
    { outcome: "cancelled", elapsedMs: 1 },
  );
  expect(await rows()).toMatchObject([{ outcome: null }]);

  const result = {
    outcome: "invalid_output",
    elapsedMs: 405,
    httpStatus: 200,
    inputTokens: 200,
    outputTokens: 8,
    cachedInputTokens: 125,
    returnedModel: "gpt-4.1-2025-04-14",
    requestId: "req_123",
  } as const;
  await settleProviderAttempt(runtime, identity, result);
  await settleProviderAttempt(runtime, identity, { outcome: "cancelled", elapsedMs: 410 });
  const settled = await rows();
  expect(settled).toMatchObject([result]);
  expect(settled[0]?.completedAt).toBeInstanceOf(Date);

  await db.delete(organizations).where(eq(organizations.id, "birch"));
  await settleProviderAttempt(runtime, identity, result);
  expect(await rows()).toEqual([]);
});

it("prepares only under the owning actor and workspace with consent, without read or update privileges", async ({
  db,
  runtime,
  identity,
}) => {
  await db
    .insert(memberships)
    .values({ organizationId: "birch", userId: actor.userId, role: "reviewer" });
  await expect(
    runtime((conn) =>
      writeWorkspace(conn, actor.userId, "birch", (tx) => prepareProviderAttempt(tx, identity)),
    ),
  ).rejects.toMatchObject({ cause: { code: "42501" } });
  await expect(prepare(runtime, { ...identity, organizationId: "alder" })).rejects.toMatchObject({
    cause: { code: "42501" },
  });
  await createAssistantStore(runtime).setConsent(admin, "birch", false);
  await expect(prepare(runtime, identity)).rejects.toMatchObject({ cause: { code: "42501" } });
  for (const statement of [
    sql`SELECT * FROM ai_provider_attempts`,
    sql`UPDATE ai_provider_attempts SET outcome = 'succeeded'`,
    sql`INSERT INTO ai_provider_attempts (outcome) VALUES ('succeeded')`,
  ]) {
    await expect(runtime((conn) => conn.execute(statement))).rejects.toMatchObject({
      cause: { code: "42501" },
    });
  }
});

it("rejects unsafe receipt metadata while retaining the authorized attempt and nullable usage", async ({
  db,
  runtime,
  identity,
}) => {
  await prepare(runtime, identity);
  for (const invalid of [
    { requestId: "a response containing private text" },
    { returnedModel: "unexpected\nmessage" },
    { inputTokens: -1 },
    { inputTokens: 8, cachedInputTokens: 9 },
    { retryAfterMs: -1 },
    { httpStatus: 600 },
  ]) {
    await expect(
      settleProviderAttempt(runtime, identity, {
        outcome: "http_error",
        elapsedMs: 100,
        ...invalid,
      }),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
  }
  await settleProviderAttempt(runtime, identity, {
    outcome: "http_error",
    elapsedMs: 100,
    httpStatus: 429,
    retryAfterMs: 2000,
  });
  expect(await db.select().from(aiProviderAttempts)).toMatchObject([
    {
      outcome: "http_error",
      httpStatus: 429,
      retryAfterMs: 2000,
      inputTokens: null,
      outputTokens: null,
    },
  ]);
});
