import { eq, sql } from "drizzle-orm";
import { assert, expect, vi } from "vite-plus/test";

import { createFundingApplication } from "@merit/applications/server";
import { appUsers, guestSessions } from "@merit/auth/schema";
import { createGuestSession, expireGuestSession } from "@merit/auth/server";
import { listWorkspaceContacts } from "@merit/contacts/server";
import { withDatabase, type Database, type DatabaseRunner } from "@merit/db";
import { recordCommitteeDecision } from "@merit/decisions/server";
import { demoGuideChapterIds } from "@merit/grantmaking/api";
import {
  getFundingRoundPage,
  getFundingApplicationPage,
  listFundingRoundHistory,
  listFundingRounds,
  listWorkspaceActivity,
  roundBudgetHistory,
} from "@merit/grantmaking/server";
import {
  exampleSeedVersion,
  ensureFundingExampleAuthors,
  fundingExampleAuthor,
  fundingExampleIntakeAuthor,
  fundingExampleIds,
  seedFundingExample,
} from "@merit/grantmaking/server/demo";
import { contactWork } from "@merit/grantmaking/testing/contact-work";
import { encodeMoney } from "@merit/money";
import { organizations } from "@merit/organizations/schema";
import { getWorkspace } from "@merit/organizations/server";
import {
  allowDemoEntry,
  readDemoWorkspace,
  startDemoWorkspace,
} from "@merit/organizations/server/demo";
import { seedWorkspace } from "@merit/organizations/testing";
import { saveFundingRecommendation } from "@merit/recommendations/server";
import { aiReviews } from "@merit/reviews/schema";
import { isCurrentAssessment } from "@merit/reviews/server/integrations";
import { fundingRounds } from "@merit/rounds/schema";
import { databaseTest as test } from "@merit/test-support/database";

import { removeExpiredDemoData } from "../src/server/demo/demo-cleanup.server";
import { createAccountDemoServices } from "../src/server/demo/demo-workspace.server";
import { createDemoServices } from "../src/server/demo/demo.server";

const seed: Parameters<typeof startDemoWorkspace>[4] = async (db, workspace, userId) =>
  seedFundingExample(db, workspace.id, userId, await ensureFundingExampleAuthors(db));

const start = (
  db: Database,
  userId: string,
  input = { fresh: false } as { fresh: boolean; resetWorkspaceId?: string },
) => startDemoWorkspace(db, { userId }, input, exampleSeedVersion, seed);

const users = (db: Database) =>
  db.insert(appUsers).values([
    { id: "alice", name: "Alice" },
    { id: "bob", name: "Bob" },
  ]);

const emptyStorage = { delete: async () => undefined, async *list() {} };

test("creates independent complete examples and resumes concurrent starts", async ({
  db,
  database,
}) => {
  await users(db);

  const [first, resumed, other] = await Promise.all(
    ["alice", "alice", "bob"].map((id) =>
      withDatabase(database.connectionString, (connection) => start(connection, id)),
    ),
  );

  assert.isDefined(first);
  assert.isDefined(resumed);
  assert.isDefined(other);
  expect(first.status).toBe("ready");
  if (first.status !== "ready" || resumed.status !== "ready" || other.status !== "ready") {
    throw new Error("seed failed");
  }
  expect(resumed.workspace.id).toBe(first.workspace.id);
  expect(other.workspace.id).not.toBe(first.workspace.id);
  expect(await getWorkspace(db, { userId: "bob" }, first.workspace.slug)).toBeNull();

  const listed = await listFundingRounds(db, { userId: "alice" }, first.workspace.slug);
  assert(listed.status === "ok");
  const rounds = listed.rounds;
  const page = await getFundingRoundPage(
    db,
    { userId: "alice" },
    { workspaceSlug: first.workspace.slug, publicId: rounds[0]!.publicId, kind: "round" },
  );

  expect(page?.round.applicationCount).toBe(3);
  expect(page && encodeMoney(page.round.totals.committed)).toEqual({
    minorUnits: "2400000",
    currency: "EUR",
  });
  expect(page?.round.totals.available && encodeMoney(page.round.totals.available)).toEqual({
    minorUnits: "3600000",
    currency: "EUR",
  });

  const ids = await fundingExampleIds(first.workspace.id);
  // The seeded decision follows the same rules as a saved one, so it can be changed.
  const decided = await getFundingApplicationPage(
    db,
    { userId: "alice" },
    { workspaceSlug: first.workspace.slug, publicId: ids.applications.A1! },
  );

  expect(decided?.decision.versions).toHaveLength(1);
  expect(decided?.decision.versions[0]?.decision).toMatchObject({
    outcome: "Fund",
    decidedBy: "Committee chair, under delegated authority",
  });
  const seeded = decided!.decision.versions[0]!.decision;
  expect(
    await recordCommitteeDecision(
      db,
      { userId: "alice" },
      {
        workspaceSlug: first.workspace.slug,
        publicId: ids.applications.A1!,
        expectedRevision: 1,
        decision: {
          outcome: seeded.outcome,
          amount: seeded.amount,
          conditions: seeded.conditions,
          reason: "Amended in the demo.",
          decidedBy: seeded.decidedBy,
          decisionDate: seeded.decisionDate,
          changeExplanation: "Checking that the seeded date is accepted.",
        },
      },
    ),
  ).toMatchObject({ status: "ok", recorded: true });
  const detail = await getFundingApplicationPage(
    db,
    { userId: "alice" },
    { workspaceSlug: first.workspace.slug, publicId: ids.applications.A3! },
  );

  expect(detail?.intake.history).toHaveLength(1);
  expect(detail?.intake.history[0]?.actor).toBe("Tomás Byrne");
  expect(detail?.application.reviews.requests).toHaveLength(2);
  // Prepared reviews remain readable before the visitor opts into live work.
  for (const applicationId of Object.values(ids.applications)) {
    const prepared = await getFundingApplicationPage(
      db,
      { userId: "alice" },
      { workspaceSlug: first.workspace.slug, publicId: applicationId },
    );
    expect(prepared?.aiReviewAvailability).toBe("provider_unconfigured");
    expect(prepared?.aiReviews).toMatchObject([
      {
        provider: "Example",
        model: "Prepared example",
        runBy: { name: "Dana Reed" },
        freshness: "current",
      },
    ]);
  }
  expect(
    await db.select().from(aiReviews).where(eq(aiReviews.organizationId, first.workspace.id)),
  ).toHaveLength(3);

  const contacts = await listWorkspaceContacts(
    db,
    { userId: "alice" },
    { workspaceSlug: first.workspace.slug },
    contactWork,
  );

  expect(contacts.status).toBe("ok");
  expect(
    await getFundingApplicationPage(
      db,
      { userId: "bob" },
      { workspaceSlug: first.workspace.slug, publicId: ids.applications.A3! },
    ),
  ).toBeNull();
});

test("reset is scoped and retryable, and old workspace requests cannot write", async ({
  db,
  database,
}) => {
  await seedWorkspace(db, {
    organization: { id: "real", slug: "real", name: "Real work" },
    user: { id: "alice", name: "Alice" },
    membership: { role: "program_manager" },
  });
  const first = await start(db, "alice");

  if (first.status !== "ready") {
    throw new Error("seed failed");
  }

  // Reset throttling measures elapsed time since creation, without delaying this test.
  await db
    .update(organizations)
    .set({ demoExpiresAt: new Date(Date.now() + 7 * 86400000 - 20000) })
    .where(eq(organizations.id, first.workspace.id));
  const input = { fresh: true, resetWorkspaceId: first.workspace.id };
  const [reset, retry] = await Promise.all(
    [1, 2].map(() =>
      withDatabase(database.connectionString, (connection) => start(connection, "alice", input)),
    ),
  );

  assert.isDefined(reset);
  assert.isDefined(retry);
  if (reset.status !== "ready" || retry.status !== "ready") {
    throw new Error("reset failed");
  }
  expect(reset.workspace.id).not.toBe(first.workspace.id);
  expect(retry.workspace.id).toBe(reset.workspace.id);
  expect(await getWorkspace(db, { userId: "alice" }, "real")).toBeDefined();
  expect(await getWorkspace(db, { userId: "alice" }, first.workspace.slug)).toBeNull();
  expect(
    await createFundingApplication(
      db,
      { userId: "alice" },
      {
        workspaceSlug: first.workspace.slug,
        publicId: "k7m2p9x4n6rt",
        requestId: crypto.randomUUID(),
        title: "Old tab",
      },
    ),
  ).toEqual({ status: "not_found" });

  await removeExpiredDemoData(db, emptyStorage);

  expect(
    await db.select().from(aiReviews).where(eq(aiReviews.organizationId, first.workspace.id)),
  ).toHaveLength(0);
  expect(
    await db.select().from(organizations).where(eq(organizations.id, first.workspace.id)),
  ).toHaveLength(0);
  expect(await getWorkspace(db, { userId: "alice" }, "real")).toBeDefined();
  expect((await db.select().from(appUsers).where(eq(appUsers.id, "alice")))[0]?.active).toBe(true);
});

test("expiry denies normal reads before cleanup and requires an explicit fresh start", async ({
  db,
}) => {
  await users(db);
  const first = await start(db, "alice");

  if (first.status !== "ready") {
    throw new Error("seed failed");
  }

  await db
    .update(organizations)
    .set({ demoExpiresAt: new Date(Date.now() - 1000) })
    .where(eq(organizations.id, first.workspace.id));

  expect(await readDemoWorkspace(db, { userId: "alice" })).toEqual({ status: "expired" });
  expect(await start(db, "alice")).toEqual({ status: "expired" });
  expect(await listFundingRounds(db, { userId: "alice" }, first.workspace.slug)).toEqual({
    status: "not_found",
  });

  const fresh = await start(db, "alice", { fresh: true });

  expect(fresh.status).toBe("ready");
});

test("failed seeding rolls back workspace and memberships", async ({ db }) => {
  await users(db);

  await expect(
    startDemoWorkspace(db, { userId: "alice" }, { fresh: false }, 1, async () => {
      throw new Error("seed failed");
    }),
  ).rejects.toThrow("seed failed");
  expect(await readDemoWorkspace(db, { userId: "alice" })).toEqual({ status: "empty" });
  expect(await db.select().from(organizations)).toHaveLength(0);
});

test("web and MCP share the hourly demo allowance across starts and resets", async ({ db }) => {
  await users(db);

  const database: DatabaseRunner = (operation) => operation(db);

  const actor = { userId: "alice" };
  const address = "192.0.2.1";
  const web = createDemoServices(
    database,
    async () => ({ status: "authenticated", actor }),
    undefined,
    async () => false,
    { enabled: true, networkAddress: address },
  );
  const mcp = createAccountDemoServices(database, address);
  using clock = vi.spyOn(Date, "now");
  clock.mockReturnValue(Date.now());
  for (let index = 0; index < 39; index++) {
    expect(await allowDemoEntry(db, address)).toBe(true);
  }

  const { state } = await web.start({ fresh: false });
  assert(state.status === "ready");
  expect(await mcp.start(actor, { fresh: false })).toEqual({ status: "limited" });
  const current = await readDemoWorkspace(db, actor);
  assert(current.status === "ready");
  expect((await web.start({ fresh: true, resetWorkspaceId: current.workspace.id })).state).toEqual({
    status: "limited",
  });
  expect(await web.read()).toEqual(state);
  for (const id of demoGuideChapterIds) {
    expect(state.guide.chapters[id].destination, id).not.toBeNull();
  }
  // MCP keeps its own result shape, naming the "What changed" and "Commit within budget" records.
  const { guide, ...ready } = state;
  expect(
    await createAccountDemoServices(database, "192.0.2.2").start(actor, { fresh: false }),
  ).toEqual({
    ...ready,
    applicationRef: guide.chapters.whatChanged.destination?.applicationRef,
    roundRef: guide.chapters.commitWithinBudget.destination?.roundRef,
  });
});

test("a missing address denies both demo entry points before provisioning", async ({ db }) => {
  await users(db);

  const database: DatabaseRunner = (operation) => operation(db);

  const web = createDemoServices(
    database,
    async () => ({ status: "signed_out" }),
    undefined,
    async () => false,
    { enabled: true },
  );
  const mcp = createAccountDemoServices(database, undefined);

  expect(await web.start({ fresh: false })).toEqual({ state: { status: "unavailable" } });
  expect(await mcp.start({ userId: "alice" }, { fresh: false })).toEqual({ status: "unavailable" });
  expect(await db.select().from(organizations)).toHaveLength(0);
  expect(await db.select().from(guestSessions)).toHaveLength(0);
});

test("a signed-out visitor works under their own fictional name, not a prepared author's", async ({
  db,
}) => {
  const web = createDemoServices(
    (operation) => operation(db),
    async () => ({ status: "signed_out" }),
    undefined,
    async () => false,
    { enabled: true, networkAddress: "192.0.2.9" },
  );

  const { state, cookie } = await web.start({ fresh: false });

  assert(state.status === "ready");
  assert.isDefined(cookie);
  const [guest] = await db.select({ userId: guestSessions.userId }).from(guestSessions);
  assert.isDefined(guest);
  const people = new Map(
    (await db.select({ id: appUsers.id, name: appUsers.name }).from(appUsers)).map((user) => [
      user.id,
      user.name,
    ]),
  );

  expect(people.get(guest.userId)).toBe("Demo visitor");
  expect(people.get(fundingExampleAuthor.id)).toBe("Dana Reed");
  expect(people.get(fundingExampleIntakeAuthor.id)).toBe("Tomás Byrne");
});

test("prepares a round history: a budget cut, a criteria revision and two authors", async ({
  db,
}) => {
  await users(db);
  const started = await start(db, "alice");
  assert(started.status === "ready");
  const actor = { userId: "alice" };
  const workspaceSlug = started.workspace.slug;
  const ids = await fundingExampleIds(started.workspace.id);

  const budget = await roundBudgetHistory(db, actor, { workspaceSlug, roundId: ids.roundId });
  assert(budget.status === "ok");
  expect(budget.entries).toHaveLength(1);
  expect(budget.entries[0]).toMatchObject({
    actor: "Dana Reed",
    before: { minorUnits: "7000000", currency: "EUR" },
    after: { minorUnits: "6000000", currency: "EUR" },
    reason: "The trustees moved €10,000 to the winter hardship fund.",
  });
  const submitted = await Promise.all(
    Object.values(ids.applications).map(async (publicId) => {
      const page = await getFundingApplicationPage(db, actor, { workspaceSlug, publicId });
      return page!.application.submission!.submittedOn!;
    }),
  );
  expect(Date.parse(budget.entries[0]!.recordedAt)).toBeLessThan(
    Math.min(...submitted.map((date) => Date.parse(date))),
  );

  const round = await getFundingRoundPage(db, actor, {
    workspaceSlug,
    publicId: ids.roundId,
    kind: "round",
  });
  expect(round?.round.budget && encodeMoney(round.round.budget)).toEqual({
    minorUnits: "6000000",
    currency: "EUR",
  });

  const activity = await listWorkspaceActivity(db, actor, { workspaceSlug });
  assert(activity.status === "ok");
  expect(
    activity.entries
      .filter((entry) => entry.subject.type === "round")
      .map((entry) => [entry.action, entry.actor]),
  ).toEqual([
    ["round.criteria_changed", "Dana Reed"],
    ["round.budget_changed", "Dana Reed"],
  ]);

  // The seeded changes took the round's revisions in order, as edits would have.
  const history = await listFundingRoundHistory(db, actor, { workspaceSlug, roundId: ids.roundId });
  assert(history.status === "ok");
  expect(history.entries.map((entry) => entry.revision)).toEqual([1, 2]);
  expect(
    await db
      .select({ revision: fundingRounds.revision })
      .from(fundingRounds)
      .where(eq(fundingRounds.id, ids.roundId)),
  ).toEqual([{ revision: 2 }]);
  const material = await db.execute<{ recorded_by_user_id: string | null }>(
    sql`select m.recorded_by_user_id from material_versions m
      join application_cases c on c.id = m.case_id
      where c.organization_id = ${started.workspace.id}`,
  );
  expect(material.rows.length).toBeGreaterThan(3);
  expect(new Set(material.rows.map((row) => row.recorded_by_user_id))).toEqual(
    new Set([fundingExampleIntakeAuthor.id]),
  );

  // Only Sam Morgan's Neighbour Table assessment rests on the earlier criteria.
  const flagged: string[][] = [];
  for (const publicId of Object.values(ids.applications)) {
    const page = await getFundingApplicationPage(db, actor, { workspaceSlug, publicId });
    for (const assessment of page!.application.assessments) {
      if (assessment.criteriaChanged) {
        flagged.push([page!.application.title, assessment.reviewer, assessment.status]);
      }
    }
  }
  expect(flagged).toEqual([["Neighbour Table", "Sam Morgan", "outdated"]]);
});

// Calendar dates and timestamps anywhere in a read model, except the ones that look ahead.
const datesIn = (value: unknown, key = ""): string[] => {
  if (value instanceof Date) {
    return [value.toISOString().slice(0, 10)];
  }
  if (typeof value === "string") {
    return /^\d{4}-\d{2}-\d{2}/.test(value) ? [value.slice(0, 10)] : [];
  }
  if (["meetingDate", "demoExpiresAt", "expiresAt"].includes(key)) {
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => datesIn(item));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([name, item]) => datesIn(item, name));
  }
  return [];
};

test("prepared history has happened by the seed day and the committee meeting is still ahead", async ({
  db,
}) => {
  await users(db);
  // Expiry is checked against the database clock, so the seed uses the real one.
  const before = new Date().toISOString().slice(0, 10);
  const seeded = await start(db, "alice");
  const after = new Date().toISOString().slice(0, 10);
  assert(seeded.status === "ready");
  const ids = await fundingExampleIds(seeded.workspace.id);
  const round = await getFundingRoundPage(
    db,
    { userId: "alice" },
    { workspaceSlug: seeded.workspace.slug, publicId: ids.roundId, kind: "round" },
  );
  assert(round !== null);
  // The example is written as of the day before seeding.
  const seedDay = new Date(Date.parse(`${round.round.snapshotDate}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);

  expect([before, after]).toContain(seedDay);
  // The meeting is still ahead on the copy's last day.
  expect(
    round.round.meetingDate! >= seeded.workspace.demoExpiresAt!.toISOString().slice(0, 10),
  ).toBe(true);

  for (const publicId of Object.values(ids.applications)) {
    const page = await getFundingApplicationPage(
      db,
      { userId: "alice" },
      { workspaceSlug: seeded.workspace.slug, publicId },
    );
    assert(page !== null);
    const { application, decision, intake, aiReviews: reviews } = page;
    const prepared = datesIn({ application, decision, history: intake.history, reviews });

    expect(prepared.length).toBeGreaterThan(0);
    expect(prepared.filter((date) => date >= seedDay)).toEqual([]);
  }

  const actor = { userId: "alice" };
  const workspaceSlug = seeded.workspace.slug;
  const budget = await roundBudgetHistory(db, actor, { workspaceSlug, roundId: ids.roundId });
  const activity = await listWorkspaceActivity(db, actor, { workspaceSlug });
  assert(budget.status === "ok");
  assert(activity.status === "ok");
  const roundDates = datesIn({
    budget: budget.entries,
    activity: activity.entries.filter((entry) => entry.subject.type === "round"),
  });

  expect(roundDates).toHaveLength(3);
  expect(roundDates.filter((date) => date >= seedDay)).toEqual([]);

  const decided = await getFundingApplicationPage(
    db,
    { userId: "alice" },
    { workspaceSlug: seeded.workspace.slug, publicId: ids.applications.A1! },
  );
  const samAssessed = decided!.application.assessments.find(
    (assessment) => assessment.reviewer === "Sam Morgan",
  )!.submission!.date;
  const criteriaChanged = activity.entries.find(
    (entry) => entry.action === "round.criteria_changed",
  )!;

  expect(criteriaChanged.recordedAt.slice(0, 10) >= samAssessed!).toBe(true);
  const decisionDate = decided!.decision.versions[0]!.decision.decisionDate;

  expect(decisionDate >= decided!.application.submission!.submittedOn!).toBe(true);
  expect(decisionDate < round.round.meetingDate!).toBe(true);
});

test("a signed-out reset expires without provisioning a guest or setting a cookie", async ({
  db,
}) => {
  const database: DatabaseRunner = (operation) => operation(db);

  for (const guestToken of [undefined, "a".repeat(64)]) {
    const web = createDemoServices(
      database,
      async () => ({ status: "signed_out" }),
      guestToken,
      async () => false,
      { enabled: true, networkAddress: "192.0.2.9" },
    );

    expect(await web.start({ fresh: true, resetWorkspaceId: crypto.randomUUID() })).toEqual({
      state: { status: "expired" },
    });
  }

  // A resume with a lapsed guest token expires the same way.
  const resume = createDemoServices(
    database,
    async () => ({ status: "signed_out" }),
    "a".repeat(64),
    async () => false,
    { enabled: true, networkAddress: "192.0.2.9" },
  );
  expect(await resume.start({ fresh: false })).toEqual({ state: { status: "expired" } });

  expect(await db.select().from(appUsers)).toHaveLength(0);
  expect(await db.select().from(guestSessions)).toHaveLength(0);
  expect(await db.select().from(organizations)).toHaveLength(0);
});

test("cleanup removes expired guest data while preserving account and sample authors", async ({
  db,
  database,
}) => {
  const guest = await createGuestSession(db, fundingExampleAuthor.name);
  const first = await start(db, guest.userId);

  if (first.status !== "ready") {
    throw new Error("seed failed");
  }

  const ids = await fundingExampleIds(first.workspace.id);
  const applicationId = ids.applications.A3;
  assert.isDefined(applicationId);
  const address = { workspaceSlug: first.workspace.slug, publicId: applicationId };
  const page = await getFundingApplicationPage(db, { userId: guest.userId }, address);
  assert(page);
  expect(
    await saveFundingRecommendation(
      db,
      { userId: guest.userId },
      {
        ...address,
        expectedRevision: page.recommendationVersion,
        expectedApplicationVersion: page.application.version,
        recommendation: {
          position: "Fund",
          allocation: { currency: "EUR", minorUnits: "1000" },
          reasoning: "Recorded in the disposable demo.",
        },
      },
      isCurrentAssessment,
    ),
  ).toMatchObject({ status: "ok" });
  expect(
    (
      await database.client.query(
        "SELECT id FROM audit_events WHERE organization_id=$1 AND action='recommendation.recorded'",
        [first.workspace.id],
      )
    ).rows,
  ).toHaveLength(1);

  await db
    .update(organizations)
    .set({ demoExpiresAt: new Date(0) })
    .where(eq(organizations.id, first.workspace.id));
  await db
    .update(guestSessions)
    .set({ expiresAt: new Date(0) })
    .where(eq(guestSessions.userId, guest.userId));
  await removeExpiredDemoData(db, emptyStorage);

  expect(
    (
      await database.client.query(
        "SELECT id FROM audit_events WHERE organization_id=$1 AND action='recommendation.recorded'",
        [first.workspace.id],
      )
    ).rows,
  ).toHaveLength(0);

  expect(await db.select().from(appUsers).where(eq(appUsers.id, guest.userId))).toHaveLength(0);
  expect(
    await db.select().from(appUsers).where(eq(appUsers.id, "merit-example-author")),
  ).toHaveLength(1);
});

test("cleanup preserves a retired guest whose demo is still active", async ({ db }) => {
  const guest = await createGuestSession(db, "Demo guest");
  const demo = await start(db, guest.userId);
  assert(demo.status === "ready");
  expect(await expireGuestSession(db, guest.token)).toBe(true);

  await removeExpiredDemoData(db, emptyStorage);

  expect(await db.select().from(appUsers).where(eq(appUsers.id, guest.userId))).toHaveLength(1);
  expect(
    await db.select().from(organizations).where(eq(organizations.id, demo.workspace.id)),
  ).toHaveLength(1);
});

test("cleanup removes every expired demo when more than one batch is due", async ({ db }) => {
  await db.insert(organizations).values(
    Array.from({ length: 101 }, (_, index) => ({
      id: crypto.randomUUID(),
      slug: `expired-${index}`,
      name: `Expired ${index}`,
      kind: "demo" as const,
      demoExpiresAt: new Date(0),
      demoSeedVersion: exampleSeedVersion,
    })),
  );

  await removeExpiredDemoData(db, emptyStorage);

  expect(await db.select().from(organizations)).toHaveLength(0);
});

test("cleanup refuses the web runtime credential", async ({ database }) => {
  await withDatabase(await database.createRuntimeConnection("web"), (runtime) =>
    expect(removeExpiredDemoData(runtime, emptyStorage)).rejects.toThrow(
      "This operation requires the maintenance database credential.",
    ),
  );
});

test("cleanup lists storage before deleting demos and leaves them intact if listing fails", async ({
  db,
}) => {
  await db.insert(organizations).values({
    id: crypto.randomUUID(),
    slug: "expired-demo",
    name: "Expired demo",
    kind: "demo",
    demoExpiresAt: new Date(0),
    demoSeedVersion: exampleSeedVersion,
  });

  const demos = () => db.select().from(organizations).where(eq(organizations.kind, "demo"));

  await expect(
    removeExpiredDemoData(db, {
      ...emptyStorage,
      list() {
        throw new Error("Storage listing unavailable.");
      },
    }),
  ).rejects.toThrow("Storage listing unavailable.");
  expect(await demos()).toHaveLength(1);

  const listedWithDemoCount: number[] = [];
  await removeExpiredDemoData(db, {
    ...emptyStorage,
    async *list() {
      listedWithDemoCount.push((await demos()).length);
      yield { key: "notes/readme", modifiedAt: new Date(0) };
    },
  });
  expect(listedWithDemoCount).toEqual([1, 0]);
});
