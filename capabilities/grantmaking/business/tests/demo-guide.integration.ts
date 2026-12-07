import { eq } from "drizzle-orm";
import { assert, expect } from "vite-plus/test";

import { applicationAuditActions } from "@merit/applications/domain";
import { applicationCases } from "@merit/applications/schema";
import type { Database } from "@merit/db";
import { compare, decodeMoney, encodeMoney, formatMoney } from "@merit/money";
import { actor, workspaceTest as it, workspaceSlug } from "@merit/organizations/testing/workspace";

import {
  demoGuideChapterIds,
  type ApplicationDestination,
  type DemoGuideChapter,
  type DemoGuideChapterId,
} from "../src/api/demo-guide";
import { exampleNeighbourTableAmendment, exampleRoundChanges } from "../src/examples/example-data";
import { endedExampleApplications, exampleApplications } from "../src/examples/example-labels";
import { getExampleRound } from "../src/examples/get-example-round";
import {
  demoGuideCandidates,
  ensureFundingExampleAuthors,
  fundingExampleIds,
  seedFundingExample,
} from "../src/server/demo";
import {
  getFundingApplicationPage,
  getFundingRoundPage,
  listWorkspaceActivity,
  readDemoGuide,
  readRoundClosure,
  roundBudgetHistory,
} from "../src/server/index";

const organizationId = "alder";
const seededAt = new Date();

const seedAndResolve = async (db: Database) => {
  await db.transaction(async (tx) =>
    seedFundingExample(
      tx,
      organizationId,
      actor.userId,
      await ensureFundingExampleAuthors(tx),
      seededAt,
    ),
  );
  return readDemoGuide(db, actor, {
    workspaceSlug,
    candidates: await demoGuideCandidates(organizationId),
  });
};

const applicationPage = async (db: Database, publicId: string) => {
  const page = await getFundingApplicationPage(db, actor, { workspaceSlug, publicId });
  assert(page !== null);
  return page;
};

const reviewer = (
  page: Awaited<ReturnType<typeof applicationPage>>,
  name: "Sam Morgan" | "Jules Patel",
) => {
  const assessment = page.application.assessments.find((item) => item.reviewer === name);
  assert(assessment?.submission);
  return assessment.submission;
};

type Resolved<K extends DemoGuideChapterId> = DemoGuideChapter<K> & {
  destination: NonNullable<DemoGuideChapter<K>["destination"]>;
};

/** What each chapter's sentence tells the visitor, checked against the seeded records. */
const claims: { [K in DemoGuideChapterId]: (db: Database, chapter: Resolved<K>) => Promise<void> } =
  {
    whatChanged: async (db, { destination, facts }) => {
      const page = await applicationPage(db, destination.applicationRef);
      const revision = page.intake.history.find(
        (entry) => entry.action === applicationAuditActions.revision,
      );
      const original = revision?.before;
      assert(original);

      expect(original.requested).toEqual(facts.before);
      expect(revision.after?.requested).toEqual(facts.after);
      expect(page.application.version).toBe(2);
      expect(reviewer(page, "Sam Morgan").applicationVersion).toBe(1);
      const text = [
        ...(original.submission?.answers ?? []).map((answer) => answer.response),
        ...original.evidence.map((item) => item.passage),
      ];
      expect(
        text.some((item) => item.includes(formatMoney(decodeMoney(facts.before), "en-GB"))),
      ).toBe(true);
    },
    citedAiReading: async (db, { destination }) => {
      const page = await applicationPage(db, destination.applicationRef);

      expect(page.application.title).toBe("Ride Together");
      const [prepared] = page.aiReviews;
      assert(prepared);
      const claims = prepared.criteria.flatMap((section) => section.claims);
      expect(claims.length).toBeGreaterThan(0);
      for (const claim of claims) {
        expect(claim.citations.filter((citation) => citation.quote.length > 0)).not.toHaveLength(0);
      }
      expect(reviewer(page, "Sam Morgan").recommendation.position).not.toBe(
        reviewer(page, "Jules Patel").recommendation.position,
      );
    },
    commitWithinBudget: async (db, { destination, facts }) => {
      const choir = await applicationPage(db, destination.applicationRef);
      const ids = await fundingExampleIds(organizationId);
      const decided = await applicationPage(
        db,
        ids.applications[exampleApplications.neighbourTable]!,
      );
      const round = await getFundingRoundPage(db, actor, {
        workspaceSlug,
        publicId: ids.roundId,
        kind: "round",
      });

      expect(choir.application.title).toBe("Harbour Choir");
      expect(choir.application.requested && encodeMoney(choir.application.requested)).toEqual(
        facts.requested,
      );
      expect(choir.application.managerRecommendation).toBeNull();
      expect(choir.decision.versions).toEqual([]);
      expect(decided.application.title).toBe("Neighbour Table");
      expect(decided.decision.versions[0]?.decision.amount).toEqual(facts.committed);
      expect(round && encodeMoney(round.round.totals.committed)).toEqual(facts.committed);
      const suggested = choir.application.assessments.map(
        (assessment) => assessment.submission?.recommendation.allocation,
      );
      expect(suggested).toHaveLength(2);
      for (const amount of suggested) {
        assert(amount);
        expect(compare(amount, decodeMoney(facts.requested))).toBeLessThan(0);
      }
    },
    seeTheTrail: async (db) => {
      const ids = await fundingExampleIds(organizationId);
      // The chapter opens the whole workspace's Activity; the trail is this year's round, and last
      // year's ended round has its own chapter.
      const activity = await listWorkspaceActivity(db, actor, { workspaceSlug });
      assert(activity.status === "ok");
      const trail = activity.entries.filter((entry) => entry.subject.roundId === ids.roundId);

      const by = (action: string) => trail.filter((entry) => entry.action === action);

      const credited = (action: string) => by(action).map((entry) => entry.actor);

      expect(credited("round.budget_changed")).toEqual(["Dana Reed"]);
      expect(credited("round.criteria_changed")).toEqual(["Dana Reed"]);
      expect(credited(applicationAuditActions.revision)).toEqual(["Tomás Byrne"]);
      expect(credited("decision.amended")).toEqual(["Dana Reed"]);
      expect(by("decision.amended")[0]?.reason).toBe(
        exampleNeighbourTableAmendment.changeExplanation,
      );
      // The budget cut keeps its reason and both amounts in the round's own history.
      const budget = await roundBudgetHistory(db, actor, { workspaceSlug, roundId: ids.roundId });
      assert(budget.status === "ok");
      expect(budget.entries).toMatchObject([
        {
          actor: "Dana Reed",
          reason: exampleRoundChanges.budget.reason,
          before: encodeMoney(exampleRoundChanges.budget.before),
          after: encodeMoney(getExampleRound(seededAt).budget),
        },
      ]);
      expect(new Set(trail.map((entry) => entry.actor)).size).toBeGreaterThanOrEqual(2);
    },
    howLastRoundClosed: async (db, { destination, facts }) => {
      const ids = await fundingExampleIds(organizationId);
      const page = await getFundingRoundPage(db, actor, {
        workspaceSlug,
        publicId: destination.roundRef,
        kind: "round",
      });
      const closure = await readRoundClosure(db, actor, {
        workspaceSlug,
        publicId: destination.roundRef,
      });
      assert(page && closure.status === "ok");
      const year = Number(getExampleRound(seededAt).title.slice(-4)) - 1;

      expect(page.round.title).toBe(`Local Connections ${year}`);
      expect(page.round.endedAt).not.toBeNull();
      expect(page.round.budget && encodeMoney(page.round.budget)).toEqual(facts.budget);
      expect(encodeMoney(page.round.totals.committed)).toEqual(facts.committed);
      expect(closure.summary).toMatchObject({
        endedBy: "Dana Reed",
        funded: 2,
        declined: 1,
        committed: facts.committed,
        unresolved: [],
        conditionsConfirmed: [
          { publicId: ids.applications[endedExampleApplications.walkingFootball] },
        ],
      });
      expect(closure.summary.endedAt! < seededAt.toISOString()).toBe(true);

      const decisions = async (label: string) =>
        (await applicationPage(db, ids.applications[label]!)).decision.versions.map(
          ({ decision }) => decision,
        );

      expect(await decisions(endedExampleApplications.filmNights)).toMatchObject([
        { outcome: "Decline" },
      ]);
      const [funded, deferred] = await decisions(endedExampleApplications.sharedAllotment);
      expect(deferred).toMatchObject({ outcome: "Defer", recorder: { name: "Dana Reed" } });
      expect(funded).toMatchObject({ outcome: "Fund", recorder: { name: "Dana Reed" } });
      expect(funded?.changeExplanation).toMatch(/lease/);
    },
  };

const checkClaim = <K extends DemoGuideChapterId>(
  db: Database,
  id: K,
  chapter: DemoGuideChapter<K>,
) => {
  const { destination, facts } = chapter;
  assert(destination !== null, `${id} has no destination`);
  return claims[id](db, { destination, facts });
};

it("confirms every chapter's destination and the seeded meeting date", async ({ db }) => {
  const guide = await seedAndResolve(db);

  for (const id of demoGuideChapterIds) {
    expect(guide.chapters[id].destination, id).not.toBeNull();
  }
  expect(guide.meetingDate).toBe(getExampleRound(seededAt).meetingDate);
  expect(guide.roundRef).toBe((await fundingExampleIds(organizationId)).roundId);
});

for (const id of demoGuideChapterIds) {
  it(`the seed supports the ${id} chapter's sentence`, async ({ db }) => {
    const guide = await seedAndResolve(db);

    await checkClaim(db, id, guide.chapters[id]);
  });
}

it("supports the opening line: Dana Reed prepared the round before an upcoming committee", async ({
  db,
}) => {
  const guide = await seedAndResolve(db);
  const { destination } = guide.chapters.whatChanged;
  assert(destination);
  const page = await applicationPage(db, destination.applicationRef);

  expect(page.round.manager).toBe("Dana Reed");
  expect(page.intake.history.map((entry) => entry.actor)).toEqual(["Tomás Byrne"]);
  expect(page.application.assessments.length).toBeGreaterThan(0);
  expect(guide.meetingDate! > seededAt.toISOString().slice(0, 10)).toBe(true);
});

it("leaves only the chapter whose record is missing without a destination", async ({ db }) => {
  const guide = await seedAndResolve(db);
  const missing: ApplicationDestination | null = guide.chapters.citedAiReading.destination;
  assert(missing);
  // Visitors cannot reach this state: deletion checks downstream work. It guards seed drift.
  await db.delete(applicationCases).where(eq(applicationCases.id, missing.applicationRef));

  const resolved = await readDemoGuide(db, actor, {
    workspaceSlug,
    candidates: await demoGuideCandidates(organizationId),
  });

  expect(resolved.chapters.citedAiReading).toEqual({ destination: null, facts: {} });
  expect(resolved.chapters.whatChanged).toEqual(guide.chapters.whatChanged);
  expect(resolved.chapters.commitWithinBudget).toEqual(guide.chapters.commitWithinBudget);
  expect(resolved.chapters.howLastRoundClosed).toEqual(guide.chapters.howLastRoundClosed);
  expect(resolved.meetingDate).toBe(guide.meetingDate);
});

it("leaves the ended round's chapter without a destination when that round is missing", async ({
  db,
}) => {
  const guide = await seedAndResolve(db);
  const candidates = await demoGuideCandidates(organizationId);
  const { howLastRoundClosed } = candidates.chapters;

  const resolved = await readDemoGuide(db, actor, {
    workspaceSlug,
    candidates: {
      ...candidates,
      chapters: {
        ...candidates.chapters,
        howLastRoundClosed: {
          ...howLastRoundClosed,
          candidate: { ...howLastRoundClosed.candidate, roundRef: "000000000000" },
        },
      },
    },
  });

  expect(resolved.chapters.howLastRoundClosed).toEqual({
    destination: null,
    facts: howLastRoundClosed.facts,
  });
  expect(resolved.chapters.seeTheTrail).toEqual(guide.chapters.seeTheTrail);
  expect(resolved.roundRef).toBe(guide.roundRef);
});
