import { eq, sql } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { assert, expect, test } from "vite-plus/test";

import { removeDemoAudit } from "@merit/audit/server/demo";
import { withDatabase, type Database, type DatabaseRunner } from "@merit/db";

import type { ProviderAttemptIdentity } from "../src/domain/provider-attempt";
import { setWorkspaceAiConsent } from "../src/server/ai-consent";
import { removeExpiredDemos } from "../src/server/demo";
import {
  prepareProviderAttempt,
  reserveProviderSpend,
  settleProviderAttempt,
} from "../src/server/persistence/commands/provider-attempts";
import { memberships, organizations } from "../src/server/persistence/membership-schema";
import {
  aiProviderAttempts,
  aiProviderSpend,
} from "../src/server/persistence/provider-attempt-schema";
import { writeWorkspace } from "../src/server/persistence/tenant";
import { actor, workspaceTest } from "./workspace-test";

const admin = { userId: "birch-manager" };
const it = workspaceTest
  .extend("runtime", { scope: "file" }, async ({ database }) => {
    const url = await database.createRuntimeConnection();

    const run: DatabaseRunner = (op) => withDatabase(url, op);

    return run;
  })
  .extend("identity", async ({ runtime, database }) => {
    await setWorkspaceAiConsent(runtime, admin, "birch", true);
    const chat = await database.client.query<{ id: string }>(
      `INSERT INTO assistant_conversations (organization_id, user_id, membership_id, status, state)
       SELECT organization_id, user_id, id, 'running', '{}' FROM memberships
       WHERE user_id = $1 AND organization_id = 'birch' RETURNING id`,
      [admin.userId],
    );
    const [conversation] = chat.rows;
    assert(conversation);
    return {
      feature: "assistant",
      attemptId: crypto.randomUUID(),
      organizationId: "birch",
      conversationId: conversation.id,
      turnNumber: 1,
      requestedModel: "gpt-4.1",
      provider: "openai",
    } satisfies ProviderAttemptIdentity;
  });

const prepare = (runtime: DatabaseRunner, identity: ProviderAttemptIdentity) =>
  runtime((db) =>
    writeWorkspace(db, admin.userId, "birch", (tx) => prepareProviderAttempt(tx, identity)),
  );

const reserveSpend = async (db: Database, identity: ProviderAttemptIdentity, amount: number) => {
  const reservation = await db.execute<{ allowed: boolean; retry_at: string | Date | null }>(
    sql`SELECT * FROM merit_reserve_ai_spend(${identity.organizationId}, ${identity.attemptId}, ${amount})`,
  );
  return reservation.rows[0];
};

const makeDemo = (db: Database, organizationId: string) =>
  db
    .update(organizations)
    .set({ kind: "demo", demoSeedVersion: 1, demoExpiresAt: new Date(0) })
    .where(eq(organizations.id, organizationId));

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

test("generates the cached-token invariant and bigint spend in Drizzle", () => {
  const { checks } = getTableConfig(aiProviderAttempts);
  const check = checks.find(
    (candidate) => candidate.name === "ai_provider_attempts_cached_input_check",
  );
  assert(check);
  const cached = '"ai_provider_attempts"."cached_input_tokens"';
  const input = '"ai_provider_attempts"."input_tokens"';

  expect(new PgDialect().sqlToQuery(check.value).sql).toBe(
    `${cached} IS NULL OR (${input} IS NOT NULL AND ${cached} <= ${input})`,
  );
  expect(aiProviderSpend.amountMicros.getSQLType()).toBe("bigint");
});

it("installs the declared provider spend indexes", async ({ database }) => {
  const { name, indexes } = getTableConfig(aiProviderSpend);
  const { rows } = await database.client.query<{ indexname: string }>(
    "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1",
    [name],
  );
  expect(new Set(rows.map(({ indexname }) => indexname))).toEqual(
    new Set([`${name}_pkey`, ...indexes.map(({ config }) => config.name)]),
  );
});

it("prepares one pending receipt per attempt with unknown usage", async ({
  db,
  runtime,
  identity,
}) => {
  await prepare(runtime, identity);
  await expect(prepare(runtime, identity)).rejects.toMatchObject({ cause: { code: "23505" } });
  expect(await db.select().from(aiProviderAttempts)).toMatchObject([
    { ...identity, outcome: null, completedAt: null, inputTokens: null },
  ]);
});

it("settles only an attempt in the matching workspace", async ({ db, runtime, identity }) => {
  await prepare(runtime, identity);
  await settleProviderAttempt(runtime, { ...identity, organizationId: "alder" }, result);
  expect(await db.select().from(aiProviderAttempts)).toMatchObject([{ outcome: null }]);
});

it("settles after the conversation and the owner's membership are removed", async ({
  db,
  runtime,
  identity,
}) => {
  await prepare(runtime, identity);
  await db.execute(sql`delete from assistant_conversations where id = ${identity.conversationId}`);
  await db.delete(memberships).where(eq(memberships.userId, admin.userId));

  await settleProviderAttempt(runtime, identity, result);
  const settled = await db.select().from(aiProviderAttempts);
  expect(settled).toMatchObject([result]);
  expect(settled[0]?.completedAt).toBeInstanceOf(Date);
});

it("retains the first outcome when settlement is repeated", async ({ db, runtime, identity }) => {
  await prepare(runtime, identity);
  await settleProviderAttempt(runtime, identity, result);
  await settleProviderAttempt(runtime, identity, { outcome: "cancelled", elapsedMs: 410 });
  expect(await db.select().from(aiProviderAttempts)).toMatchObject([result]);
});

it("rejects cached tokens when the input total is unknown", async ({ db, runtime, identity }) => {
  await prepare(runtime, identity);
  await expect(
    settleProviderAttempt(runtime, identity, {
      outcome: "succeeded",
      elapsedMs: 1,
      cachedInputTokens: 0,
    }),
  ).rejects.toMatchObject({ cause: { constraint: "ai_provider_attempts_cached_input_check" } });
  expect(await db.select().from(aiProviderAttempts)).toMatchObject([{ outcome: null }]);
});

it("stores a settlement larger than a 32-bit spend amount", async ({ db, runtime, identity }) => {
  await prepare(runtime, identity);
  expect(await runtime((conn) => reserveSpend(conn, identity, 1000))).toMatchObject({
    allowed: true,
  });

  const amount = 2_147_483_648n;
  await runtime((conn) =>
    conn.execute(sql`
      SELECT merit_settle_ai_provider_attempt(
        ${identity.organizationId}, ${identity.attemptId}, 'succeeded', 1,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, ${amount}
      )
    `),
  );
  expect(await db.select({ amount: aiProviderSpend.amountMicros }).from(aiProviderSpend)).toEqual([
    { amount },
  ]);
});

it("removes the receipt on expired workspace cleanup even when a late settlement arrives", async ({
  db,
  runtime,
  identity,
}) => {
  await prepare(runtime, identity);
  await settleProviderAttempt(runtime, identity, result);
  await db
    .update(organizations)
    .set({ kind: "demo", demoSeedVersion: 1, demoExpiresAt: new Date(0) })
    .where(eq(organizations.id, identity.organizationId));
  await removeExpiredDemos(db, async (tx, id) => {
    await removeDemoAudit(tx, id);
  });
  expect(
    await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.id, identity.organizationId)),
  ).toEqual([]);
  expect(await db.select().from(aiProviderAttempts)).toEqual([]);
  await settleProviderAttempt(runtime, identity, result);
  expect(await db.select().from(aiProviderAttempts)).toEqual([]);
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
  await setWorkspaceAiConsent(runtime, admin, "birch", false);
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

it("serializes the last shared budget across two independently connected workers", async ({
  db,
  runtime,
  identity,
}) => {
  const other = { organizationId: "alder", attemptId: crypto.randomUUID() };
  await prepare(runtime, identity);
  await db.insert(aiProviderAttempts).values({
    ...other,
    feature: "ai_review",
    runId: crypto.randomUUID(),
    requestedModel: "claude-haiku-5-5",
    provider: "anthropic",
  });
  await db.execute(
    sql`INSERT INTO ai_provider_spend VALUES (gen_random_uuid(), NULL, clock_timestamp(), 4500000)`,
  );

  const reserve = ({ organizationId, attemptId }: typeof other) =>
    runtime((conn) =>
      conn.execute<{ allowed: boolean; retry_at: string }>(
        sql`SELECT * FROM merit_reserve_ai_spend(${organizationId}, ${attemptId}, 1000000)`,
      ),
    );

  const both = await Promise.all([reserve(identity), reserve(other)]);
  expect(both.filter((r) => r.rows[0]?.allowed)).toHaveLength(1);
  expect(both.find((r) => !r.rows[0]?.allowed)?.rows[0]?.retry_at).toBeTruthy();
});

it("refuses a single request above its cap when no spend is recorded", async ({
  db,
  runtime,
  identity,
}) => {
  await prepare(runtime, identity);
  expect(await runtime((conn) => reserveSpend(conn, identity, 6000001))).toEqual({
    allowed: false,
    retry_at: null,
  });

  await makeDemo(db, identity.organizationId);
  expect(await runtime((conn) => reserveSpend(conn, identity, 2000001))).toEqual({
    allowed: false,
    retry_at: null,
  });
  expect(await db.select().from(aiProviderSpend)).toEqual([]);
});

it("counts older spend toward the UTC month but not the rolling day", async ({
  db,
  runtime,
  identity,
  database,
}) => {
  const next = { ...identity, attemptId: crypto.randomUUID() };
  await prepare(runtime, identity);
  await prepare(runtime, next);

  // On the first UTC day, same-month spend cannot be more than 24 hours old.
  // Freeze the migrated function's clock and roll back the temporary schema and settings.
  await database.client.query("BEGIN");
  try {
    await database.client.query(`
      CREATE SCHEMA spend_test_clock;
      CREATE FUNCTION spend_test_clock.clock_timestamp() RETURNS timestamptz
        LANGUAGE sql STABLE RETURN TIMESTAMPTZ '2026-02-14 12:00:00+00';
      ALTER FUNCTION public.merit_reserve_ai_spend(text, uuid, bigint)
        SET search_path TO spend_test_clock, pg_catalog, pg_temp;
      INSERT INTO ai_provider_spend VALUES
        (gen_random_uuid(), NULL, spend_test_clock.clock_timestamp() - interval '25 hours', 89000000),
        (gen_random_uuid(), NULL, spend_test_clock.clock_timestamp(), 100000);
    `);
    expect(await reserveSpend(db, identity, 100000)).toEqual({ allowed: true, retry_at: null });
    const refused = await reserveSpend(db, next, 1000000);
    expect(refused?.allowed).toBe(false);
    assert(refused?.retry_at);
    expect(new Date(refused.retry_at).toISOString()).toBe("2026-03-01T00:00:00.000Z");
  } finally {
    await database.client.query("ROLLBACK");
  }
});

it("admits a demo request when other workspaces have spent more than its demo allowance", async ({
  db,
  runtime,
  identity,
}) => {
  await prepare(runtime, identity);
  await makeDemo(db, identity.organizationId);
  await makeDemo(db, "alder");
  await db.execute(sql`INSERT INTO ai_provider_spend VALUES
    (gen_random_uuid(), NULL, clock_timestamp(), 2100000),
    (gen_random_uuid(), 'alder', clock_timestamp(), 2200000)`);

  expect(await runtime((conn) => reserveSpend(conn, identity, 1000000))).toEqual({
    allowed: true,
    retry_at: null,
  });
});

it("keeps unknown charges across demo deletion and releases only confirmed savings", async ({
  db,
  runtime,
  identity,
}) => {
  const attempts = [
    identity,
    { ...identity, attemptId: crypto.randomUUID() },
    { ...identity, attemptId: crypto.randomUUID() },
  ];
  for (const attempt of attempts) {
    await prepare(runtime, attempt);
  }
  await makeDemo(db, identity.organizationId);

  const reserve = (attempt: ProviderAttemptIdentity, amount: number) =>
    runtime((conn) => reserveSpend(conn, attempt, amount));

  const [a, b, c] = attempts;
  assert(a && b && c);
  expect(await reserve(a, 1200000)).toMatchObject({ allowed: true });
  expect(await reserve(b, 1200000)).toMatchObject({ allowed: false });
  await settleProviderAttempt(runtime, a, { outcome: "not_sent", elapsedMs: 1 });
  expect(await reserve(b, 1200000)).toMatchObject({ allowed: true });
  await settleProviderAttempt(runtime, b, { outcome: "timeout", elapsedMs: 90_000 });
  await settleProviderAttempt(runtime, b, { outcome: "not_sent", elapsedMs: 1 });
  expect(await reserve(c, 900000)).toMatchObject({ allowed: false });
  await removeExpiredDemos(db, async (tx, id) => {
    await removeDemoAudit(tx, id);
  });
  const held = await db
    .select({ amount: aiProviderSpend.amountMicros, demo: aiProviderSpend.demoOrganizationId })
    .from(aiProviderSpend)
    .where(eq(aiProviderSpend.attemptId, b.attemptId));
  expect(held).toEqual([{ amount: 1200000n, demo: null }]);
});

it("combines calendar-month and rolling-day limits and returns the later release time", async ({
  db,
  runtime,
  identity,
}) => {
  await prepare(runtime, identity);
  await db.execute(sql`INSERT INTO ai_provider_spend VALUES
    (gen_random_uuid(), NULL, date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', 90000000),
    (gen_random_uuid(), NULL, now(), 6000000)`);
  const result = await runtime((conn) =>
    conn.execute<{ correct: boolean }>(
      sql`SELECT NOT allowed AND retry_at >=
      ((date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC')
      AND retry_at >= now() + interval '23 hours' AS correct
      FROM merit_reserve_ai_spend('birch', ${identity.attemptId}, 1)`,
    ),
  );
  expect(result.rows).toEqual([{ correct: true }]);
});

it("charges actual usage once and surfaces an ISO retry time for a spend-limited request", async ({
  db,
  runtime,
  identity,
}) => {
  const pending = { ...identity, attemptId: crypto.randomUUID() };
  const bounds = { inputBytes: 200, maxOutputTokens: 256 };
  await prepare(runtime, identity);
  await prepare(runtime, pending);
  await reserveProviderSpend(runtime, identity, bounds);
  await settleProviderAttempt(runtime, identity, result);
  await settleProviderAttempt(runtime, identity, { outcome: "not_sent", elapsedMs: 1 });
  expect(
    (
      await db.execute(
        sql`SELECT amount_micros FROM ai_provider_spend WHERE attempt_id = ${identity.attemptId}`,
      )
    ).rows,
  ).toEqual([{ amount_micros: "464" }]);
  const inserted = await db.execute<{ release: string | Date }>(sql`
    INSERT INTO ai_provider_spend VALUES (gen_random_uuid(), NULL, clock_timestamp(), 5999536)
    RETURNING reserved_at + interval '24 hours' AS release`);
  const release = inserted.rows[0]?.release;
  assert(release);
  await expect(reserveProviderSpend(runtime, pending, bounds)).rejects.toMatchObject({
    retryAt: new Date(release).toISOString(),
  });
});
