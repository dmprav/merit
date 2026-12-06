import { sql } from "drizzle-orm";
import { expect } from "vite-plus/test";

import { withDatabase, type Database } from "@merit/db";

import { memberships } from "../src/server/persistence/membership-schema";
import {
  admitProviderCall,
  assistantConversationBusy,
  countRunningAssistantConversations,
  finishProviderCall,
  providerAdmissionLimits,
  providerAdmissionRefusal,
  type ProviderCallKind,
} from "../src/server/persistence/provider-admission";
import { writeWorkspace } from "../src/server/persistence/tenant";
import { actor, workspaceTest } from "./workspace-test";

const it = workspaceTest.extend("runtimeUrl", { scope: "file" }, async ({ database }) =>
  database.createRuntimeConnection(),
);

const admit = (
  runtimeUrl: string,
  userId: string,
  slug: string,
  kind: "assistant_step" | "ai_review" = "assistant_step",
) =>
  withDatabase(runtimeUrl, (db) =>
    writeWorkspace(db, userId, slug, (tx) =>
      admitProviderCall(tx, { organizationId: slug === "birch" ? "birch" : "alder", userId, kind }),
    ),
  );

const fill = async (
  database: { client: { query: (text: string, values?: unknown[]) => Promise<unknown> } },
  count: number,
  started: string,
  finished: boolean,
) => {
  await database.client.query(
    `insert into provider_admissions (organization_id, user_id, kind, started_at, finished_at)
     select 'alder', 'dana', 'ai_review', statement_timestamp() - $2::interval,
       case when $3 then statement_timestamp() - $2::interval else null end
     from generate_series(1, $1)`,
    [count, started, finished],
  );
};

const minute = 60 * 1000;

/** The refusal's retry time, as milliseconds from now. */
const retryIn = (refused: { ok: boolean; retryAt?: string }) =>
  new Date(refused.retryAt ?? Number.NaN).getTime() - Date.now();

it("derives both admission helper identities from the transaction", async ({ database }) => {
  const { rows } = await database.client.query<{ pronargs: number }>(`
    select pronargs from pg_proc where pronamespace = 'public'::regnamespace
    and proname in ('merit_prune_provider_admissions', 'merit_user_running_assistant_conversations')`);
  expect(rows.map((row) => row.pronargs)).toEqual([0, 0]);
});

it("admits one call and finishes it once", async ({ runtimeUrl }) => {
  const admitted = await admit(runtimeUrl, actor.userId, "alder");
  expect(admitted.ok).toBe(true);
  if (!admitted.ok) {
    return;
  }

  await withDatabase(runtimeUrl, (db) =>
    writeWorkspace(db, actor.userId, "alder", async (tx) => {
      await finishProviderCall(tx, admitted.id);
      await finishProviderCall(tx, admitted.id);
    }),
  );

  const finished = await withDatabase(runtimeUrl, (db) =>
    writeWorkspace(db, actor.userId, "alder", (tx) =>
      tx.execute<{ open: number }>(
        sql`select count(*)::int as open from provider_admissions where id = ${admitted.id} and finished_at is null`,
      ),
    ),
  );
  expect(finished.rows[0]?.open).toBe(0);
});

it("refuses a third call in flight and releases the slot when the call finishes or ages out", async ({
  database,
  runtimeUrl,
}) => {
  await fill(database, providerAdmissionLimits.inFlight, "0 seconds", false);
  expect(await admit(runtimeUrl, actor.userId, "alder")).toEqual({
    ok: false,
    reason: "in_flight",
  });

  await database.client.query(
    "update provider_admissions set finished_at = started_at where organization_id = 'alder'",
  );
  const admitted = await admit(runtimeUrl, actor.userId, "alder");
  expect(admitted.ok).toBe(true);

  await database.client.query("delete from provider_admissions where organization_id = 'alder'");
  await fill(database, providerAdmissionLimits.inFlight, "151 seconds", false);
  expect(
    await withDatabase(runtimeUrl, (db) =>
      writeWorkspace(db, actor.userId, "alder", (tx) => providerAdmissionRefusal(tx, "alder")),
    ),
  ).toBeNull();
});

it("admits only one of two concurrent calls for the last workspace slot", async ({
  database,
  db,
  locks,
}) => {
  await db.insert(memberships).values({
    organizationId: "alder",
    userId: "birch-manager",
    role: "reviewer",
    email: "birch-manager@example.test",
  });
  await fill(database, providerAdmissionLimits.inFlight - 1, "0 seconds", false);

  const request = (connection: Database, userId: string, kind: ProviderCallKind) =>
    writeWorkspace(connection, userId, "alder", (tx) =>
      admitProviderCall(tx, { organizationId: "alder", userId, kind }),
    );

  const competing = await locks.race(
    async (connection) => {
      const first = await request(connection, actor.userId, "assistant_step");
      return { status: first.ok ? "ok" : first.reason };
    },
    (connection) => request(connection, "birch-manager", "ai_review"),
  );
  expect(competing).toEqual({ ok: false, reason: "in_flight" });
});

it("refuses the next call once the hourly cap is reached", async ({ database, runtimeUrl }) => {
  await fill(database, providerAdmissionLimits.hourly, "0 seconds", true);
  const refused = await admit(runtimeUrl, actor.userId, "alder");
  expect(refused).toMatchObject({ ok: false, reason: "hourly" });
  // The oldest call in the full hour started just now, so the hour frees an hour from now.
  expect(Math.abs(retryIn(refused) - 60 * minute)).toBeLessThan(minute);
});

it("tells when the oldest call in a full hour ages out", async ({ database, runtimeUrl }) => {
  await fill(database, 1, "50 minutes", true);
  await fill(database, providerAdmissionLimits.hourly - 1, "5 minutes", true);
  const refused = await admit(runtimeUrl, actor.userId, "alder");
  expect(refused).toMatchObject({ ok: false, reason: "hourly" });
  expect(Math.abs(retryIn(refused) - 10 * minute)).toBeLessThan(minute);
});

it("refuses the next call once the daily cap is reached", async ({ database, runtimeUrl }) => {
  await fill(database, providerAdmissionLimits.daily, "2 hours", true);
  const refused = await admit(runtimeUrl, actor.userId, "alder");
  expect(refused).toMatchObject({ ok: false, reason: "daily" });
  // Admissions drop a day after they start, and the oldest started two hours ago.
  expect(Math.abs(retryIn(refused) - 22 * 60 * minute)).toBeLessThan(minute);
});

it("waits for the day, not the hour, when both caps are full", async ({ database, runtimeUrl }) => {
  await fill(
    database,
    providerAdmissionLimits.daily - providerAdmissionLimits.hourly,
    "2 hours",
    true,
  );
  await fill(database, providerAdmissionLimits.hourly, "30 minutes", true);
  const refused = await admit(runtimeUrl, actor.userId, "alder");
  expect(refused).toMatchObject({ ok: false, reason: "hourly" });
  expect(Math.abs(retryIn(refused) - 22 * 60 * minute)).toBeLessThan(minute);
});

it("gives no retry time for a busy workspace", async ({ database, runtimeUrl }) => {
  await fill(database, providerAdmissionLimits.inFlight, "0 seconds", false);
  expect(await admit(runtimeUrl, actor.userId, "alder")).toEqual({
    ok: false,
    reason: "in_flight",
  });
});

it("drops admissions older than a day before counting the budget", async ({
  database,
  runtimeUrl,
}) => {
  await fill(database, providerAdmissionLimits.hourly, "25 hours", true);
  await database.client
    .query(`insert into provider_admissions (organization_id, user_id, kind, started_at)
    values ('birch', 'birch-manager', 'ai_review', statement_timestamp() - interval '25 hours')`);
  const admitted = await admit(runtimeUrl, actor.userId, "alder");
  expect(admitted.ok).toBe(true);
  const remaining = await database.client.query<{ organization_id: string }>(
    "select organization_id from provider_admissions where started_at < statement_timestamp() - interval '24 hours'",
  );
  expect(remaining.rows).toEqual([{ organization_id: "birch" }]);
});

it("lets a reviewer admit a step", async ({ db, database, runtimeUrl }) => {
  await database.client.query(
    "insert into app_users (id, name, clerk_user_id) values ('rita', 'Rita Reviewer', 'seed_rita') on conflict (id) do nothing",
  );
  await db.insert(memberships).values({
    organizationId: "alder",
    userId: "rita",
    role: "reviewer",
    email: "rita@example.test",
  });
  expect(await admit(runtimeUrl, "rita", "alder", "assistant_step")).toMatchObject({ ok: true });
});

it("counts a person's running assistant conversations in every workspace", async ({
  db,
  database,
  runtimeUrl,
}) => {
  await db.insert(memberships).values({
    organizationId: "birch",
    userId: actor.userId,
    role: "reviewer",
    email: "dana@example.test",
  });
  await database.client.query(
    "insert into assistant_consents (organization_id, granted_by) values ('alder', 'dana'), ('birch', 'dana')",
  );
  await database.client.query(
    `INSERT INTO assistant_conversations (organization_id, user_id, membership_id, status, state)
     SELECT organization_id, user_id, id, CASE organization_id WHEN 'birch' THEN 'running' ELSE 'awaiting_approval' END, '{}'
     FROM memberships WHERE user_id IN ($1, 'birch-manager')`,
    [actor.userId],
  );

  await withDatabase(runtimeUrl, async (db) => {
    expect(
      await writeWorkspace(db, actor.userId, "alder", countRunningAssistantConversations),
    ).toBe(1);
    expect(
      await writeWorkspace(db, "birch-manager", "birch", countRunningAssistantConversations),
    ).toBe(1);
    expect(
      await writeWorkspace(db, "birch-manager", "alder", countRunningAssistantConversations),
    ).toBe(0);
  });
});

it("starts only one of a person's concurrent conversations across workspaces", async ({
  db,
  locks,
}) => {
  await db.insert(memberships).values({
    organizationId: "birch",
    userId: actor.userId,
    role: "reviewer",
    email: "dana@example.test",
  });

  const start = (slug: string) => (connection: Database) =>
    writeWorkspace(connection, actor.userId, slug, async (tx) => {
      if (await assistantConversationBusy(tx, actor.userId)) {
        return { status: "busy" };
      }
      const inserted = await tx.execute(sql`
        insert into assistant_conversations (organization_id, user_id, membership_id, status, state)
        select organization_id, user_id, id, 'running', '{}' from memberships
        where organization_id = ${slug} and user_id = ${actor.userId}
      `);
      expect(inserted.rowCount).toBe(1);
      return { status: "ok" };
    });

  expect(await locks.race(start("alder"), start("birch"))).toEqual({ status: "busy" });
});
