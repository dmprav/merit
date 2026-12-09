import { sql } from "drizzle-orm";
import { assert, describe, expect } from "vite-plus/test";

import { removeDemoAudit } from "@merit/audit/server/demo";
import { readWorkspaceActivity as readActivity, readAuditHistory } from "@merit/audit/server/read";
import { readTransaction, type Database } from "@merit/db";
import { databaseTest } from "@merit/test-support/database";

import { recordAuditEvent } from "../src/server/integrations";

const readWorkspaceActivity = (db: Database, input: Parameters<typeof readActivity>[1]) =>
  readTransaction(db, (tx) => readActivity(tx, input));

// Events reference existing workspaces and people. Seed them directly so the audit
// store stays independent of the capabilities that own them.
const test = databaseTest.extend("workspaces", { auto: true }, async ({ db }) => {
  await db.execute(
    sql`INSERT INTO organizations (id, slug, name) VALUES ('alder', 'alder', 'Alder Foundation'), ('birch', 'birch', 'Birch Foundation')`,
  );
  await db.execute(
    sql`INSERT INTO app_users (id, name) VALUES ('dana', 'Dana Reed'), ('birch-manager', 'Birch manager')`,
  );
});

const scope = {
  organizationId: "alder",
  targetTypes: ["round", "application", "assessment", "recommendation"],
};

const event = {
  organizationId: "alder",
  actor: { userId: "dana", name: "Dana Reed", provenance: { interface: "web" as const } },
  action: "recommendation.recorded",
  target: { type: "recommendation", id: "k7m2p9x4n6rt", revision: 1 },
};

test("snapshots the actor's current name and retains it with verified MCP provenance after a profile rename", async ({
  db,
  database,
}) => {
  // The caller supplies no name, so the recorder takes the profile name at recording time.
  await db.transaction((tx) =>
    recordAuditEvent(tx, {
      ...event,
      actor: {
        userId: event.actor.userId,
        provenance: { interface: "mcp", clientId: "verified-client" },
      },
    }),
  );
  await database.client.query("UPDATE app_users SET name='Dana Newname' WHERE id='dana'");
  const { rows } = await database.client.query("SELECT * FROM audit_events");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    organization_id: event.organizationId,
    actor_user_id: event.actor.userId,
    actor_name: "Dana Reed",
    provenance: { interface: "mcp", clientId: "verified-client" },
    action: event.action,
    target_type: event.target.type,
    target_id: event.target.id,
    target_revision: event.target.revision,
    id: expect.any(String) as unknown,
    recorded_at: expect.any(Date) as unknown,
  });

  const result = await readWorkspaceActivity(db, scope);
  assert(result.status === "ok");
  expect(result.events).toMatchObject([
    { actorName: "Dana Reed", provenance: { interface: "mcp", clientId: "verified-client" } },
  ]);
});

test("keeps events in the caller's transaction, including rollback", async ({ db, database }) => {
  const rollback = new Error("Caller rolled back");
  await expect(
    db.transaction(async (tx) => {
      await recordAuditEvent(tx, event);
      const result = await tx.execute(sql`select action from audit_events`);
      expect(result.rows).toEqual([{ action: event.action }]);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
  expect((await database.client.query("SELECT id FROM audit_events")).rows).toEqual([]);
});

test("rejects changing or deleting a recorded event", async ({ db, database }) => {
  await db.transaction((tx) => recordAuditEvent(tx, event));
  await expect(
    database.client.query("UPDATE audit_events SET actor_name='Changed'"),
  ).rejects.toMatchObject({ code: "23514" });
  await expect(database.client.query("DELETE FROM audit_events")).rejects.toMatchObject({
    code: "23514",
  });
  expect((await database.client.query("SELECT actor_name FROM audit_events")).rows).toEqual([
    { actor_name: "Dana Reed" },
  ]);
});

test("removes events only for an expired demo workspace", async ({ db, database }) => {
  await db.transaction((tx) => recordAuditEvent(tx, event));
  await db.transaction((tx) => removeDemoAudit(tx, "alder"));
  expect((await database.client.query("SELECT id FROM audit_events")).rows).toHaveLength(1);
  await database.client.query(
    "UPDATE organizations SET kind='demo', demo_expires_at=now()+interval '1 hour', demo_seed_version=1 WHERE id='alder'",
  );
  await db.transaction((tx) => removeDemoAudit(tx, "alder"));
  expect((await database.client.query("SELECT id FROM audit_events")).rows).toHaveLength(1);
  await database.client.query(
    "UPDATE organizations SET demo_expires_at=now()-interval '1 hour' WHERE id='alder'",
  );
  await db.transaction((tx) => removeDemoAudit(tx, "alder"));
  expect((await database.client.query("SELECT id FROM audit_events")).rows).toHaveLength(0);
});

const record = (
  tx: Parameters<typeof recordAuditEvent>[0],
  overrides: Partial<Parameters<typeof recordAuditEvent>[1]> = {},
) => recordAuditEvent(tx, { ...event, ...overrides });

describe("reading workspace activity", () => {
  test("lists the workspace's events newest first and pages by a stable cursor, including ties", async ({
    db,
  }) => {
    // One transaction gives every event the same recorded time; the id breaks the tie.
    await db.transaction(async (tx) => {
      for (let revision = 1; revision <= 5; revision++) {
        await record(tx, { target: { ...event.target, revision } });
      }
    });
    await db.transaction((tx) =>
      record(tx, { action: "recommendation.recorded", target: { ...event.target, revision: 6 } }),
    );

    const first = await readWorkspaceActivity(db, { ...scope, organizationId: "alder", limit: 4 });
    assert(first.status === "ok" && first.nextCursor !== null);
    expect(first.events).toHaveLength(4);
    expect(first.events[0]).toMatchObject({ targetRevision: 6, actorName: "Dana Reed" });
    const second = await readWorkspaceActivity(db, {
      ...scope,
      organizationId: "alder",
      limit: 4,
      after: first.nextCursor,
    });
    assert(second.status === "ok");
    expect(second.nextCursor).toBeNull();

    const all = [...first.events, ...second.events];
    expect(all).toHaveLength(6);
    expect(new Set(all.map((entry) => entry.id)).size).toBe(6);
    const ordered = [...all].sort(
      (left, right) =>
        right.recordedAt.getTime() - left.recordedAt.getTime() || (right.id < left.id ? -1 : 1),
    );
    expect(all.map((entry) => entry.id)).toEqual(ordered.map((entry) => entry.id));
  });

  test("returns a full final page without a cursor and nothing for a workspace without events", async ({
    db,
  }) => {
    await db.transaction((tx) => record(tx));

    expect(
      await readWorkspaceActivity(db, { ...scope, organizationId: "alder", limit: 1 }),
    ).toMatchObject({ status: "ok", nextCursor: null, events: [{ action: event.action }] });
    expect(await readWorkspaceActivity(db, { ...scope, organizationId: "birch" })).toEqual({
      status: "ok",
      events: [],
      people: [],
      nextCursor: null,
    });
  });

  test("scopes trusted reads to the caller's authorized workspace and record types", async ({
    db,
  }) => {
    await db.transaction(async (tx) => {
      await record(tx);
      await record(tx, {
        action: "membership.access_changed",
        target: { type: "membership", id: "dana", revision: null },
      });
      await record(tx, {
        organizationId: "birch",
        actor: { ...event.actor, userId: "birch-manager" },
      });
    });
    expect(
      await readWorkspaceActivity(db, { organizationId: "alder", targetTypes: ["recommendation"] }),
    ).toMatchObject({ events: [{ action: "recommendation.recorded" }] });
    expect(
      await readWorkspaceActivity(db, { organizationId: "birch", targetTypes: ["membership"] }),
    ).toMatchObject({ events: [], people: [] });
  });

  test("filters by recorded person and by historical round", async ({ db, database }) => {
    await database.client.query("INSERT INTO app_users (id, name) VALUES ('rae', 'Rae Quinn')");
    await db.transaction(async (tx) => {
      await record(tx, {
        action: "application.created",
        target: { type: "application", id: "app1", revision: 0 },
      });
      await record(tx, {
        action: "assessment.recorded",
        target: { type: "assessment", id: "a1", revision: 1 },
        context: { roundId: "round1" },
      });
      await record(tx, {
        actor: { userId: "rae", name: "Rae Quinn", provenance: { interface: "web" } },
        action: "round.budget_changed",
        target: { type: "round", id: "round1", revision: 1 },
        context: { roundId: "round1" },
      });
    });
    await db.transaction((tx) =>
      record(tx, {
        actor: {
          userId: "rae",
          name: null,
          provenance: { interface: "mcp", clientId: "assistant" },
        },
        action: "round.created",
        target: { type: "round", id: "round1", revision: 0 },
        context: { roundId: "round1" },
      }),
    );

    const read = (input: Partial<Parameters<typeof readWorkspaceActivity>[1]>) =>
      readWorkspaceActivity(db, { ...scope, organizationId: "alder", ...input });

    const actions = async (input: Parameters<typeof read>[0]) => {
      const result = await read(input);
      assert(result.status === "ok");
      return result.events.map((entry) => entry.action).sort();
    };

    expect(await actions({ actorUserId: "rae" })).toEqual([
      "round.budget_changed",
      "round.created",
    ]);
    expect(await actions({ actorUserId: "dana" })).toEqual([
      "application.created",
      "assessment.recorded",
    ]);
    expect(await actions({ roundId: "round1" })).toEqual([
      "assessment.recorded",
      "round.budget_changed",
      "round.created",
    ]);
    expect(await actions({ roundId: "missing" })).toEqual([]);
    expect(await actions({ actorUserId: "dana", roundId: "round1" })).toEqual([
      "assessment.recorded",
    ]);
  });

  test("lists everyone with recorded activity by their latest known name", async ({
    db,
    database,
  }) => {
    await database.client.query("INSERT INTO app_users (id, name) VALUES ('rae', 'Rae Quinn')");

    const dana = (name: string | null, recordedAt: string) =>
      db.transaction((tx) =>
        record(tx, { actor: { ...event.actor, name }, recordedAt: new Date(recordedAt) }),
      );

    await dana("Dana Reed", "2026-11-01T10:00:00Z");
    await dana("Dana Newname", "2026-11-02T10:00:00Z");
    // An unnamed event never hides a known name.
    await dana(null, "2026-11-03T10:00:00Z");
    await db.transaction((tx) =>
      record(tx, { actor: { userId: "rae", name: "Rae Quinn", provenance: null } }),
    );

    const result = await readWorkspaceActivity(db, scope);
    assert(result.status === "ok");
    expect(result.people).toEqual([
      { userId: "dana", name: "Dana Newname" },
      { userId: "rae", name: "Rae Quinn" },
    ]);
  });

  test("preserves historical time and unknown attribution without inventing provenance", async ({
    db,
    database,
  }) => {
    const recordedAt = new Date("2020-01-01T00:00:00Z");
    await db.transaction((tx) =>
      record(tx, {
        actor: { userId: "dana", name: null, provenance: null },
        recordedAt,
        target: { ...event.target, name: "Historical proposal" },
        context: { roundId: "historical-round", applicationId: "historical-application" },
        details: { reason: "Recorded evidence" },
      }),
    );
    const page = await readWorkspaceActivity(db, scope);
    assert(page.status === "ok");
    expect(page.events).toMatchObject([
      {
        actorName: null,
        provenance: null,
        recordedAt,
        targetName: "Historical proposal",
        roundId: "historical-round",
        applicationId: "historical-application",
      },
    ]);
    expect(page.events[0]).not.toHaveProperty("details");
    expect(
      (await database.client.query("SELECT format_version, details FROM audit_events")).rows,
    ).toEqual([{ format_version: 1, details: { reason: "Recorded evidence" } }]);
  });

  test("carries the recorded reason only for the actions the caller names", async ({ db }) => {
    const application = { type: "application", id: "app1" };
    await db.transaction(async (tx) => {
      await record(tx, {
        action: "application.withdraw",
        target: { ...application, revision: 1 },
        details: { reason: "The applicant stepped back." },
      });
      await record(tx, {
        action: "application.revision_recorded",
        target: { ...application, revision: 2 },
        details: { reason: "Revised venue costs." },
      });
    });

    const reasons = async (reasonActions?: string[]) => {
      const page = await readWorkspaceActivity(db, { ...scope, reasonActions });
      assert(page.status === "ok");
      return Object.fromEntries(page.events.map((entry) => [entry.action, entry.reason]));
    };

    expect(await reasons(["application.withdraw"])).toEqual({
      "application.withdraw": "The applicant stepped back.",
      "application.revision_recorded": null,
    });
    expect(await reasons()).toEqual({
      "application.withdraw": null,
      "application.revision_recorded": null,
    });
  });

  test("lists the people with recorded activity only on the first page", async ({ db }) => {
    await db.transaction(async (tx) => {
      await record(tx, { target: { ...event.target, revision: 1 } });
      await record(tx, { target: { ...event.target, revision: 2 } });
    });

    const first = await readWorkspaceActivity(db, { ...scope, limit: 1 });
    assert(first.status === "ok" && first.nextCursor !== null);
    const second = await readWorkspaceActivity(db, { ...scope, limit: 1, after: first.nextCursor });
    assert(second.status === "ok");

    expect(first.people).toEqual([{ userId: "dana", name: "Dana Reed" }]);
    expect(second.people).toEqual([]);
  });

  test("treats an undecodable cursor as invalid input", async ({ db }) => {
    expect(
      await readWorkspaceActivity(db, { ...scope, organizationId: "alder", after: "not-a-cursor" }),
    ).toEqual({ status: "invalid" });
  });
});

describe("reading subject history", () => {
  const subject = {
    organizationId: "alder",
    targetTypes: ["recommendation"],
    targetId: event.target.id,
  };

  test("pages a subject's history newest first by a stable cursor, including timestamp ties", async ({
    db,
  }) => {
    const tied = new Date("2026-11-01T10:00:00Z");
    await db.transaction(async (tx) => {
      await record(tx, {
        target: { ...event.target, revision: 0 },
        recordedAt: new Date("2026-10-31T10:00:00Z"),
      });
      for (let revision = 1; revision <= 22; revision++) {
        await record(tx, { target: { ...event.target, revision }, recordedAt: tied });
      }
      await record(tx, {
        target: { ...event.target, revision: 23 },
        recordedAt: new Date("2026-11-02T10:00:00Z"),
      });
    });

    const first = await readAuditHistory(db, subject);
    expect(first.entries).toHaveLength(20);
    assert(first.nextCursor);
    const rest = await readAuditHistory(db, { ...subject, after: first.nextCursor });
    expect(rest.entries).toHaveLength(4);
    expect(rest.nextCursor).toBeNull();

    const entries = [...first.entries, ...rest.entries];
    expect(entries.at(0)?.targetRevision).toBe(23);
    expect(entries.at(-1)?.targetRevision).toBe(0);
    // Events recorded at the same time continue in descending id order across the page boundary.
    const tiedIds = entries.slice(1, -1).map((entry) => entry.id);
    expect(new Set(tiedIds).size).toBe(22);
    expect(tiedIds).toEqual(tiedIds.toSorted().toReversed());
  });

  test("limits a history to the caller's workspace, subject types, subject, assignment and action", async ({
    db,
  }) => {
    await db.transaction(async (tx) => {
      await record(tx, { context: { assignmentId: "assignment-a" } });
      await record(tx, {
        action: "recommendation.amended",
        context: { assignmentId: "assignment-b" },
      });
      await record(tx, {
        target: { ...event.target, id: "other" },
        context: { assignmentId: "assignment-a" },
      });
      await record(tx, {
        action: "round.renamed",
        target: { type: "round", id: event.target.id, revision: 1 },
      });
      await record(tx, {
        organizationId: "birch",
        actor: { ...event.actor, userId: "birch-manager" },
      });
    });

    const events = async (input: Partial<Parameters<typeof readAuditHistory>[1]>) =>
      (await readAuditHistory(db, { ...subject, ...input })).entries
        .map((entry) => `${entry.organizationId}:${entry.targetId}:${entry.action}`)
        .sort();

    expect(await events({})).toEqual([
      "alder:k7m2p9x4n6rt:recommendation.amended",
      "alder:k7m2p9x4n6rt:recommendation.recorded",
    ]);
    expect(await events({ targetId: undefined, assignmentId: "assignment-a" })).toEqual([
      "alder:k7m2p9x4n6rt:recommendation.recorded",
      "alder:other:recommendation.recorded",
    ]);
    expect(await events({ action: "recommendation.amended" })).toEqual([
      "alder:k7m2p9x4n6rt:recommendation.amended",
    ]);
    expect(await events({ targetTypes: ["round"] })).toEqual(["alder:k7m2p9x4n6rt:round.renamed"]);
    expect(await events({ organizationId: "birch" })).toEqual([
      "birch:k7m2p9x4n6rt:recommendation.recorded",
    ]);
  });
});

test.for([{ after: "invalid" }, { limit: 51 }])(
  "rejects subject history requests with %j",
  async (change, { db }) => {
    await expect(
      readAuditHistory(db, {
        organizationId: "alder",
        targetTypes: ["recommendation"],
        targetId: event.target.id,
        ...change,
      }),
    ).rejects.toMatchObject({ name: "ZodError" });
  },
);
