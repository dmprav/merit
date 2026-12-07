import { readFileSync } from "node:fs";

import { assert, expect } from "vite-plus/test";
import { z } from "zod";

import { editFundingApplication } from "@merit/applications/server";
import { appUsers } from "@merit/auth/schema";
import { migrate } from "@merit/db/migrate";
import { encodeRoundOverview } from "@merit/grantmaking/api";
import { getExampleRound } from "@merit/grantmaking/examples";
import {
  getFundingApplicationPage,
  getFundingRoundPage,
  listFundingRounds,
  listWorkspaceApplications,
  searchWorkspace,
} from "@merit/grantmaking/server";
import { seedExampleRounds } from "@merit/grantmaking/testing";
import { applicationWork } from "@merit/grantmaking/testing/application-work";
import { actor } from "@merit/organizations/testing/workspace";
import { loadFundingRoundPage } from "@merit/product/grantmaking";
import { loadWorkspace } from "@merit/product/workspace";
import { databaseTest } from "@merit/test-support/database";

import { createLocalWebIdentity } from "../src/development/local-workspace.server";
import { readInvitationKey } from "../src/server/runtime-config.server";
import { createWebServices } from "../src/server/services.server";
import { createTransport } from "./fixtures/transport-test";

const seededAt = new Date();
const it = databaseTest.extend("seeded", async ({ db }) => {
  await seedExampleRounds(db, undefined, seededAt);
  const listed = await listFundingRounds(db, actor, "alder");
  assert(listed.status === "ok");
  // Last year's ended round sorts first; the open round is this year's.
  const round = listed.rounds.find((summary) => summary.endedAt === null);

  assert.isDefined(round);

  return { workspaceSlug: round.workspaceSlug, publicId: round.publicId, kind: "round" as const };
});

it("keeps local access independent of Clerk linking and enforces current permissions", async ({
  db,
  database,
  seeded: pageInput,
}) => {
  const { services } = createTransport(db);
  const { currentIdentity } = createLocalWebIdentity(new Request("http://127.0.0.1/app"), (use) =>
    use(db),
  );
  const local = { ...services, currentIdentity };
  await seedExampleRounds(db, "user_linked");
  await seedExampleRounds(db);

  expect((await loadWorkspace(local)).status).toBe("ok");
  expect((await loadFundingRoundPage(pageInput, local)).status).toBe("ok");
  expect(await loadFundingRoundPage({ ...pageInput, workspaceSlug: "birch" }, local)).toEqual({
    status: "not_found",
  });
  expect(
    (
      await database.client.query<{ clerk_user_id: string | null }>(
        "SELECT clerk_user_id FROM app_users WHERE id = 'dana'",
      )
    ).rows[0]?.clerk_user_id,
  ).toBe("user_linked");

  await database.client.query(
    "UPDATE app_users SET active = false WHERE id = 'local-workspace-manager'",
  );

  expect(await loadFundingRoundPage(pageInput, local)).toEqual({ status: "not_found" });

  await database.client.query(
    "UPDATE app_users SET active = true WHERE id = 'local-workspace-manager'",
  );
  await database.client.query("DELETE FROM memberships WHERE user_id = 'local-workspace-manager'");

  expect(await loadFundingRoundPage(pageInput, local)).toEqual({ status: "not_found" });
  expect(await loadWorkspace(local)).toEqual({ status: "no_workspace" });
});

it("runs migrations and seed repeatedly without overwriting existing data", async ({
  db,
  database,
  seeded: pageInput,
}) => {
  await database.client.query(
    "UPDATE funding_rounds SET title = 'Edited title' WHERE organization_id = 'alder'",
  );
  await migrate(database.client);
  await seedExampleRounds(db);

  expect((await getFundingRoundPage(db, actor, pageInput))?.round.title).toBe("Edited title");
  expect(
    (await database.client.query("SELECT * FROM drizzle.__drizzle_migrations")).rows,
  ).toHaveLength(
    z
      .object({ entries: z.array(z.unknown()) })
      .parse(
        JSON.parse(
          readFileSync(
            new URL("../../foundation/db/database/migrations/meta/_journal.json", import.meta.url),
            "utf8",
          ),
        ),
      ).entries.length,
  );
});

it("creates independent applications with exact amounts and permanent public IDs", async ({
  db,
  database,
  seeded: pageInput,
}) => {
  const original = encodeRoundOverview(getExampleRound(seededAt));
  const rounds = (
    await database.client.query<{
      public_id: string;
      title: string;
      budget_minor_units: string;
      ended: boolean;
    }>(
      "SELECT id AS public_id, title, budget_minor_units, ended_at IS NOT NULL AS ended FROM funding_rounds ORDER BY organization_id, ended_at NULLS FIRST",
    )
  ).rows;
  const applications = (
    await database.client.query<{ public_id: string; round_id: string }>(
      "SELECT id AS public_id, round_id FROM application_cases ORDER BY organization_id, round_id, position",
    )
  ).rows;

  // This year's round and last year's ended round in each of Alder and Birch.
  expect(new Set(rounds.map((round) => round.public_id)).size).toBe(4);
  expect(rounds.map((round) => round.ended)).toEqual([false, true, false, true]);
  expect(new Set(applications.map((application) => application.public_id)).size).toBe(14);

  for (const row of [...rounds, ...applications]) {
    expect(row.public_id).toMatch(/^[0-9a-hjkmnp-tv-z]{12}$/);
  }

  expect(rounds[0]!.public_id).toBe(pageInput.publicId);
  const current = applications.filter(
    (application) => application.round_id === rounds[0]!.public_id,
  );
  expect(current).toHaveLength(4);
  original.id = rounds[0]!.public_id;
  for (const [index, application] of original.applications.entries()) {
    application.id = current[index]!.public_id;
  }

  const seededContacts = (
    await database.client.query<{ id: string; name: string }>(
      "SELECT id, name FROM contacts WHERE organization_id = 'alder'",
    )
  ).rows;

  // Six for this year's round, and the three applicants of last year's.
  expect(seededContacts).toHaveLength(9);

  const contactIds = new Map(seededContacts.map((contact) => [contact.name, contact.id]));
  for (const application of original.applications) {
    const contactId = contactIds.get(application.submission!.contact!);

    assert.isDefined(contactId);

    application.contactId = contactId;

    for (const review of [...application.reviews.requests, ...application.reviews.assessments]) {
      const reviewerId = contactIds.get(review.reviewer);

      assert.isDefined(reviewerId);

      review.contactId = reviewerId;
    }
  }

  expect(
    encodeRoundOverview({
      ...(await getFundingRoundPage(db, actor, pageInput))!.round,
      applications: await Promise.all(
        original.applications.map(
          async (application) =>
            (await getFundingApplicationPage(db, actor, {
              workspaceSlug: "alder",
              publicId: application.id,
            }))!.application,
        ),
      ),
    }),
  ).toMatchObject({
    ...original,
    managerUserId: "dana",
    managerNeedsReassignment: false,
    applications: original.applications.map((application) => ({
      ...application,
      managerRecommendation: application.managerRecommendation && {
        ...application.managerRecommendation,
        author: { name: original.manager },
      },
    })),
  });

  expect(rounds[0]).toMatchObject({
    title: original.title,
    budget_minor_units: original.budget!.minorUnits,
  });
  const material = (
    await database.client.query<{
      title: string;
      source_kind: string;
    }>("SELECT title, source_kind FROM material_versions ORDER BY case_id, version")
  ).rows;
  expect(material).toHaveLength(16);
  for (const row of material) {
    expect(row.title).not.toBe("");
    expect(row.source_kind).toBe("fictional_example");
  }
  await expect(
    database.client.query("UPDATE material_versions SET title = title"),
  ).rejects.toThrow();
});

it("seeds the current title and applicant of every application for workspace search", async ({
  db,
  database,
  seeded: pageInput,
}) => {
  const stored = await database.client.query<{ title: string; applicant: string; stored: boolean }>(
    `SELECT c.search_title AS title, c.search_applicant AS applicant,
       (c.search_title = m.title
         AND c.search_applicant = coalesce(m.applicant_organization, '')) AS stored
     FROM application_cases c
     JOIN material_versions m ON m.case_id = c.id AND m.version = c.material_version`,
  );

  expect(stored.rows).toHaveLength(14);
  for (const row of stored.rows) {
    expect(row.title).not.toBe("");
    expect(row.stored).toBe(true);
  }
  const seeded = stored.rows.find((row) => row.applicant !== "");
  assert.isDefined(seeded);

  const found = await searchWorkspace(db, actor, {
    workspaceSlug: pageInput.workspaceSlug,
    query: `${seeded.applicant} ${seeded.title}`,
  });
  assert(found.status === "ok");
  expect(found.applications.results.map((result) => result.title)).toContain(seeded.title);
  expect(
    await searchWorkspace(db, actor, {
      workspaceSlug: "alder",
      query: getExampleRound().title.toUpperCase(),
    }),
  ).toMatchObject({
    status: "ok",
    rounds: { total: 1, results: [{ title: getExampleRound().title, matchQuality: "exact" }] },
  });
});

it("resolves public identities under current permissions and preserves them across edits and reseeding", async ({
  db,
  database,
  seeded: pageInput,
}) => {
  const listed = await listFundingRounds(db, actor, "alder");
  assert(listed.status === "ok");
  const summary = listed.rounds.find((round) => round.endedAt === null);

  assert.isDefined(summary);

  const page = await getFundingRoundPage(db, actor, {
    workspaceSlug: summary.workspaceSlug,
    publicId: summary.publicId,
    kind: "round",
  });

  expect(page).not.toBeNull();

  const listedApplications = await listWorkspaceApplications(db, actor, {
    workspaceSlug: "alder",
    roundId: page!.round.id,
  });
  assert(listedApplications.status === "ok");
  const application = listedApplications.applications[2];

  assert.isDefined(application);

  const request = {
    workspaceSlug: "alder",
    publicId: application.id,
  };

  expect((await getFundingApplicationPage(db, actor, request))?.application.id).toBe(
    application.id,
  );
  expect(
    await getFundingApplicationPage(db, actor, { ...request, workspaceSlug: "birch" }),
  ).toBeNull();
  expect(await getFundingApplicationPage(db, { userId: "birch-manager" }, request)).toBeNull();

  const current = (await getFundingApplicationPage(db, actor, request))!;
  const started = await editFundingApplication(
    db,
    actor,
    {
      ...request,
      expectedRevision: current.intake.revision,
      change: { action: "start_revision", kind: "correction" },
    },
    applicationWork,
  );
  assert(started.status === "ok");
  const drafted = await editFundingApplication(
    db,
    actor,
    {
      ...request,
      expectedRevision: started.revision,
      change: {
        action: "save_revision",
        draft: {
          kind: "correction",
          reason: "Correct the title",
          content: { title: "Renamed application" },
        },
      },
    },
    applicationWork,
  );
  assert(drafted.status === "ok");
  expect(
    await editFundingApplication(
      db,
      actor,
      {
        ...request,
        expectedRevision: drafted.revision,
        change: { action: "publish_revision" },
      },
      applicationWork,
    ),
  ).toMatchObject({ status: "ok" });
  await database.client.query(
    "UPDATE organizations SET name = 'Renamed foundation' WHERE id = 'alder'",
  );
  await seedExampleRounds(db);
  const renamed = await getFundingApplicationPage(db, actor, request);

  expect(renamed!.application.title).toBe("Renamed application");
  expect(renamed!.workspaceSlug).toBe("alder");
  expect(renamed!.round.id).toBe(page!.round.id);
  expect(renamed!.application.id).toBe(application.id);

  const refreshed = await listWorkspaceApplications(db, actor, {
    workspaceSlug: "alder",
    roundId: pageInput.publicId,
  });
  assert(refreshed.status === "ok");
  expect(refreshed.applications.find((row) => row.id === application.id)?.title).toBe(
    "Renamed application",
  );

  await database.client.query("DELETE FROM memberships WHERE user_id = 'dana'");

  expect(await getFundingApplicationPage(db, actor, request)).toBeNull();
});

databaseTest(
  "does not issue another provisioning invitation for a seeded owner",
  async ({ db }) => {
    await seedExampleRounds(db);
    const operator = { userId: "operator" };
    await db.insert(appUsers).values({ id: operator.userId, name: "Operator" });
    const { operatorOrganizations } = createWebServices({
      invitationKey: () => readInvitationKey({}, true),
      database: async (operation) => operation(db),
      identity: {
        isOperator: async (actor) => actor.userId === operator.userId,
        verifiedEmails: async () => [],
        displayName: async () => null,
      },
      startReviewerMessage: async () => false,
      startOrganizationInvitation: async () => false,
    });

    expect(await operatorOrganizations.read(operator, { organizationId: "alder" })).toMatchObject({
      status: "ok",
      value: { hasOwner: true, owner: { name: "Dana Reed" }, invitation: null },
    });
    expect(
      await operatorOrganizations.invite(operator, {
        organizationId: "alder",
        email: "next@example.test",
      }),
    ).toEqual({
      status: "already_joined",
    });
  },
);
