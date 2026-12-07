import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { assert, expect } from "vite-plus/test";

import { createFundingApplication, selectApplicationContact } from "@merit/applications/server";
import { changeWorkspaceContact } from "@merit/contacts/server";
import type { Database } from "@merit/db";
import { demoGuideChapterIds, type DemoGuideCandidates } from "@merit/grantmaking/api";
import {
  createGrantmakingService,
  getFundingRoundOverview,
  readDemoGuide,
  readRoundClosure,
} from "@merit/grantmaking/server";
import {
  demoGuideCandidates,
  ensureFundingExampleAuthors,
  seedFundingExample,
} from "@merit/grantmaking/server/demo";
import { actor, workspaceTest as it, workspaceSlug } from "@merit/organizations/testing/workspace";
import { createFundingRound } from "@merit/rounds/server";

import { contactWork } from "./contact-work";

type Records = { roundId: string; applicationId: string; contactId: string };

type Query = (
  service: ReturnType<typeof createGrantmakingService>,
  records: Records,
  db: Database,
) => Promise<unknown>;

const placeholders: Records = {
  roundId: "000000000001",
  applicationId: "000000000001",
  contactId: randomUUID(),
};

const round = ({ roundId }: Records) => ({ workspaceSlug, roundId });

const application = ({ applicationId }: Records) => ({ workspaceSlug, applicationId });

const notFound = { status: "not_found" };

const forbidden = { status: "forbidden" };

const euros = (minorUnits: string) => ({ minorUnits, currency: "EUR" as const });

// The guide's candidates name the readable records; its facts never depend on them.
const guideCandidates = ({ roundId, applicationId }: Records): DemoGuideCandidates => ({
  roundId,
  chapters: {
    whatChanged: {
      candidate: { kind: "application", applicationRef: applicationId, tab: "reviews" },
      facts: { before: euros("1800000"), after: euros("2200000") },
    },
    citedAiReading: {
      candidate: { kind: "application", applicationRef: applicationId, tab: "reviews" },
      facts: {},
    },
    commitWithinBudget: {
      candidate: { kind: "application", applicationRef: applicationId, tab: "reviews" },
      facts: { requested: euros("3000000"), committed: euros("2400000") },
    },
    seeTheTrail: { candidate: { kind: "activity" }, facts: {} },
    howLastRoundClosed: {
      candidate: { kind: "round", roundRef: roundId },
      facts: { committed: euros("2600000"), budget: euros("4000000") },
    },
  },
});

const unresolvedGuide = (candidates: DemoGuideCandidates) => ({
  roundRef: null,
  meetingDate: null,
  chapters: Object.fromEntries(
    demoGuideChapterIds.map((id) => [
      id,
      { destination: null, facts: candidates.chapters[id].facts },
    ]),
  ),
});

// Each read with the result it returns to a workspace member without grant access.
const queries: [string, Query, unknown][] = [
  ["round list", (service) => service.grantmakingPages.listRounds(actor, workspaceSlug), forbidden],
  [
    "workspace applications",
    (service) => service.grantmakingPages.listWorkspaceApplications(actor, { workspaceSlug }),
    forbidden,
  ],
  [
    "workspace search",
    (service) => service.grantmaking.searchWorkspace(actor, { workspaceSlug, query: "community" }),
    forbidden,
  ],
  [
    "round page",
    (service, { roundId }) =>
      service.grantmakingPages.readRoundPage(actor, {
        workspaceSlug,
        publicId: roundId,
        kind: "round",
      }),
    null,
  ],
  [
    "application page",
    (service, { applicationId }) =>
      service.grantmakingPages.readApplicationPage(actor, {
        workspaceSlug,
        publicId: applicationId,
      }),
    null,
  ],
  [
    "working revision",
    (service, ids) => service.applicationRecords.readWorkingRevision(actor, application(ids)),
    notFound,
  ],
  [
    "withdrawal reviews",
    (service, ids) => service.applicationRecords.readWithdrawalReviews(actor, application(ids)),
    notFound,
  ],
  [
    "round summaries",
    (service) => service.grantmaking.listRoundSummaries(actor, { workspaceSlug }),
    forbidden,
  ],
  ["round overview", (service, ids) => service.grantmaking.readRound(actor, round(ids)), notFound],
  [
    "applications",
    (service, ids) => service.grantmaking.listApplications(actor, round(ids)),
    notFound,
  ],
  [
    "application context",
    (service, ids) => service.grantmaking.readApplication(actor, application(ids)),
    notFound,
  ],
  [
    "round content",
    (service, ids) =>
      service.grantmaking.roundContent(actor, { ...round(ids), section: "details" }),
    notFound,
  ],
  [
    "application content",
    (service, ids) =>
      service.grantmaking.applicationContent(actor, { ...application(ids), section: "details" }),
    notFound,
  ],
  [
    "round history",
    (service, ids) => service.grantmaking.roundHistory(actor, round(ids)),
    notFound,
  ],
  [
    "round closure",
    (_service, { roundId }, db) =>
      readRoundClosure(db, actor, { workspaceSlug, publicId: roundId }),
    notFound,
  ],
  [
    "demo guide",
    (_service, records, db) =>
      readDemoGuide(db, actor, { workspaceSlug, candidates: guideCandidates(records) }),
    unresolvedGuide(guideCandidates(placeholders)),
  ],
  [
    "application history",
    (service, ids) =>
      service.grantmaking.applicationHistory(actor, { ...application(ids), history: "intake" }),
    notFound,
  ],
  [
    "contact applications",
    (service, { contactId }) =>
      service.grantmaking.listContactApplications(actor, { workspaceSlug, contactId }),
    notFound,
  ],
  ["reviews", (service, ids) => service.grantmaking.listReviews(actor, application(ids)), notFound],
];

for (const [name, query] of queries) {
  it(`PostgreSQL rejects writes during an independent ${name} query`, async ({ db }) => {
    // Inject an accidental persistence write into the actual transaction used by the query.
    const transaction: Database["transaction"] = (read, options) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`update organizations set name = name where false`);
        return read(tx);
      }, options);

    const guarded = new Proxy(db, {
      get(target, property, receiver): unknown {
        return property === "transaction" ? transaction : Reflect.get(target, property, receiver);
      },
    });
    const service = createGrantmakingService({
      database: (operation) => operation(guarded),
    });

    await expect(query(service, placeholders, guarded)).rejects.toMatchObject({
      cause: { code: "25006" },
    });
  });
}

it("queries share a caller-owned transaction without committing its pending changes", async ({
  db,
}) => {
  let roundId = "";
  const rollback = new Error("Roll back the caller's work");
  await expect(
    db.transaction(async (tx) => {
      const created = await createFundingRound(tx, actor, {
        workspaceSlug,
        requestId: randomUUID(),
        title: "Uncommitted round",
      });
      assert(created.status === "ok");
      roundId = created.publicId;
      expect(await getFundingRoundOverview(tx, actor, { workspaceSlug, roundId })).toMatchObject({
        status: "ok",
        round: { title: "Uncommitted round" },
      });
      throw rollback;
    }),
  ).rejects.toBe(rollback);

  expect(await getFundingRoundOverview(db, actor, { workspaceSlug, roundId })).toEqual({
    status: "not_found",
  });
});

const createReadableRecords = async (db: Database): Promise<Records> => {
  const round = await createFundingRound(db, actor, {
    workspaceSlug,
    requestId: randomUUID(),
    title: "Community grants",
  });
  assert(round.status === "ok");
  const application = await createFundingApplication(db, actor, {
    workspaceSlug,
    publicId: round.publicId,
    requestId: randomUUID(),
    title: "Community meals",
  });
  assert(application.status === "ok");
  const contact = await changeWorkspaceContact(
    db,
    actor,
    {
      workspaceSlug,
      contactId: randomUUID(),
      action: "create",
      details: { name: "Leah Martin", email: "leah@example.test", affiliation: "" },
    },
    contactWork,
  );
  assert(contact.status === "ok");
  const linked = await selectApplicationContact(db, actor, {
    workspaceSlug,
    publicId: application.publicId,
    expectedRevision: 0,
    contactId: contact.contact.id,
  });
  assert(linked.status === "ok");
  return {
    roundId: round.publicId,
    applicationId: application.publicId,
    contactId: contact.contact.id,
  };
};

for (const [name, query, denied] of queries) {
  it(`denies the ${name} query to a workspace member without grant access`, async ({
    db,
    database,
  }) => {
    const records = await createReadableRecords(db);
    const service = createGrantmakingService({ database: (operation) => operation(db) });
    expect(await query(service, records, db)).not.toEqual(denied);

    await database.client.query(
      "UPDATE memberships SET role = 'member' WHERE organization_id = 'alder' AND user_id = 'dana'",
    );

    expect(await query(service, records, db)).toEqual(denied);
  });
}

const seedDemoGuide = async (db: Database) => {
  await db.transaction(async (tx) =>
    seedFundingExample(tx, "alder", actor.userId, await ensureFundingExampleAuthors(tx)),
  );
  return demoGuideCandidates("alder");
};

it("never confirms demo guide records through another workspace", async ({ db }) => {
  const candidates = await seedDemoGuide(db);
  expect(await readDemoGuide(db, actor, { workspaceSlug, candidates })).not.toEqual(
    unresolvedGuide(candidates),
  );

  expect(
    await readDemoGuide(db, { userId: "birch-manager" }, { workspaceSlug, candidates }),
  ).toEqual(unresolvedGuide(candidates));
  // Another workspace's manager can read their own Activity, but none of the seeded records.
  const own = await readDemoGuide(
    db,
    { userId: "birch-manager" },
    { workspaceSlug: "birch", candidates },
  );
  expect(own.chapters.seeTheTrail.destination).toEqual({ kind: "activity" });
  expect({
    ...own,
    chapters: { ...own.chapters, seeTheTrail: unresolvedGuide(candidates).chapters.seeTheTrail },
  }).toEqual(unresolvedGuide(candidates));
});
