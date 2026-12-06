import { randomUUID } from "node:crypto";

import { encodeApplicationMaterial } from "@merit/applications/domain";
import { recordApplicationChange } from "@merit/applications/server/demo";
import { ensureInactiveUser } from "@merit/auth/server";
import { seedExampleContacts } from "@merit/contacts/server/demo";
import { sha256Hex } from "@merit/crypto";
import type { Database, Transaction } from "@merit/db";
import { encodeDecision } from "@merit/decisions/domain";
import { encodeMoney, toDecimal } from "@merit/money";
import { insertAiReview } from "@merit/reviews/server/demo";
import { decodeRound, encodeRound } from "@merit/rounds/domain";
import { insertPreparedRound, recordPreparedRoundChange } from "@merit/rounds/server/demo";

import { decodeApplication, encodeRoundOverview } from "../domain/encoding";
import { applicationRecordSchema } from "../domain/model";
import { exampleDayOffset, shiftCalendarDate, shiftInstant } from "../examples/dated-example";
import { demoGuideCandidatesFor } from "../examples/demo-guide";
import { exampleAiReviewProvider, exampleAiReviews } from "../examples/example-ai-reviews";
import { exampleDecisions, exampleRound, exampleRoundChanges } from "../examples/example-data";
import { exampleApplications } from "../examples/example-labels";
import { exampleWorkshopOriginalRequest } from "../examples/example-workshop-saturdays";
import { getExampleRound } from "../examples/get-example-round";
import { insertExampleApplication, deleteDemoFunding } from "./persistence/commands/demo";

export const exampleSeedVersion = 4;
/** Prepares the round, recommendations and decision, and runs the prepared AI reviews. */
export const fundingExampleAuthor = { id: "merit-example-author", name: exampleRound.manager };
/** Entered the applications and their revision; a second fictional program manager. */
export const fundingExampleIntakeAuthor = {
  id: "merit-example-intake-author",
  name: "Tomás Byrne",
};

/** Both fictional authors are inactive users with no membership. */
export const ensureFundingExampleAuthors = async (db: Database) => ({
  preparedByUserId: await ensureInactiveUser(db, fundingExampleAuthor),
  intakeByUserId: await ensureInactiveUser(db, fundingExampleIntakeAuthor),
});

type FundingExampleAuthors = Awaited<ReturnType<typeof ensureFundingExampleAuthors>>;

const workshopApplication = exampleApplications.workshopSaturdays;

/** Fixture labels stay in the scenario; each workspace gets its own stable record identities. */
export const fundingExampleIds = async (organizationId: string) => {
  const example = getExampleRound();

  const id = async (label: string) => {
    const hash = await sha256Hex(JSON.stringify([organizationId, label]));
    return Array.from(Buffer.from(hash.slice(0, 24), "hex"), (byte) =>
      "0123456789abcdefghjkmnpqrstvwxyz".charAt(byte & 31),
    ).join("");
  };

  const applications = Object.fromEntries(
    await Promise.all(
      example.applications.map(
        async (application) => [application.id, await id(application.id)] as const,
      ),
    ),
  );
  return {
    roundId: await id(example.id),
    applications,
  };
};

/**
 * The records each demo guide chapter opens in this workspace, with the example amounts its
 * sentence names. Pure: `readDemoGuide` confirms which records still exist.
 */
export const demoGuideCandidates = async (organizationId: string) =>
  demoGuideCandidatesFor(await fundingExampleIds(organizationId));

/** One prepared review per example application, written as the example's manager. The demo never calls a provider. */
const seedPreparedAiReview = async (
  db: Transaction,
  options: {
    organizationId: string;
    roundId: string;
    caseId: string;
    applicationId: string;
    applicationVersion: number;
    example: ReturnType<typeof getExampleRound>;
    authorUserId: string;
  },
) => {
  const { example, applicationId } = options;
  const prepared = exampleAiReviews[applicationId];
  if (!prepared) {
    throw new Error(`Missing prepared AI review for application: ${applicationId}`);
  }
  await insertAiReview(db, {
    organizationId: options.organizationId,
    runId: randomUUID(),
    caseId: options.caseId,
    applicationVersion: options.applicationVersion,
    roundId: options.roundId,
    criteriaVersion: example.criteriaVersion,
    ...exampleAiReviewProvider,
    runBy: { userId: options.authorUserId, name: fundingExampleAuthor.name },
    provenance: { interface: "web" },
    titles: example.criteria.map((criterion) => criterion.title),
    output: prepared,
    recordedAt: new Date(`${example.snapshotDate}T10:00:00Z`),
  });
};

const seededContent = (
  application: ReturnType<typeof encodeRoundOverview>["applications"][number],
  ids: Awaited<ReturnType<typeof fundingExampleIds>>,
  contactIds: Awaited<ReturnType<typeof seedExampleContacts>>,
) => {
  const reviews = structuredClone(application.reviews);
  for (const review of [...reviews.requests, ...reviews.assessments]) {
    const contactId = contactIds.get(review.contactId);
    if (!contactId) {
      throw new Error(`Missing seeded contact for review: ${review.contactId}`);
    }
    review.contactId = contactId;
  }

  const seededApplicationId = ids.applications[application.id];
  if (!seededApplicationId) {
    throw new Error(`Missing seeded ID for application: ${application.id}`);
  }
  return {
    ...application,
    id: seededApplicationId,
    reviews,
    contactId: application.contactId ? (contactIds.get(application.contactId) ?? null) : null,
  };
};

/** A prepared decision dated with the rest of the example and recorded that afternoon. */
const datedDecision = (applicationId: string, days: number) => {
  const decision = exampleDecisions[applicationId];
  return (
    decision &&
    encodeDecision({
      ...decision,
      decisionDate: shiftCalendarDate(decision.decisionDate, days),
      recordedAt: shiftInstant(new Date(`${decision.decisionDate}T16:00:00Z`), days).toISOString(),
    })
  );
};

const seedExampleApplication = async (
  db: Transaction,
  options: {
    organizationId: string;
    roundId: string;
    authors: FundingExampleAuthors;
    position: number;
    example: ReturnType<typeof getExampleRound>;
    application: ReturnType<typeof encodeRoundOverview>["applications"][number];
    ids: Awaited<ReturnType<typeof fundingExampleIds>>;
    contactIds: Awaited<ReturnType<typeof seedExampleContacts>>;
    days: number;
  },
) => {
  const {
    organizationId,
    roundId,
    authors,
    position,
    example,
    application,
    ids,
    contactIds,
    days,
  } = options;
  const content = seededContent(application, ids, contactIds);
  const earlierMaterial =
    application.id === workshopApplication
      ? originalWorkshopMaterial(example, content, days)
      : undefined;
  const saved = await insertExampleApplication(db, {
    organizationId,
    roundId,
    position,
    snapshot: content,
    decision: datedDecision(application.id, days),
    revision: earlierMaterial ? 1 : 0,
    recordedByUserId: authors.intakeByUserId,
    preparedByUserId: authors.preparedByUserId,
    earlierMaterial: earlierMaterial
      ? [
          {
            content: encodeApplicationMaterial(earlierMaterial),
            reason: "The original request used a free venue.",
            recordedAt: shiftInstant(new Date("2027-01-08T12:00:00Z"), days),
          },
        ]
      : [],
  });
  await seedPreparedAiReview(db, {
    organizationId,
    roundId,
    caseId: saved.id,
    applicationId: application.id,
    applicationVersion: content.version,
    example,
    authorUserId: authors.preparedByUserId,
  });
  if (earlierMaterial) {
    await recordApplicationChange(db, {
      organizationId,
      publicId: saved.id,
      revision: 1,
      actor: { userId: authors.intakeByUserId },
      provenance: null,
      roundId,
      action: "revision",
      recordedAt: shiftInstant(new Date("2027-01-17T12:00:00Z"), days),
      reason: "The applicant lost the free venue and submitted a revised request.",
      before: { application: earlierMaterial, workingRevision: null },
      after: {
        application: decodeApplication(content),
        workingRevision: null,
      },
    });
  }
};

/**
 * Dana Reed cut the budget before any submission, then revised the criteria after the first
 * assessment. The round starts as it was authored (version 1, €70,000) and each change is replayed
 * through the rounds rules, so the history is what an edit would have recorded.
 */
const seedRoundHistory = async (
  db: Transaction,
  options: {
    organizationId: string;
    snapshot: ReturnType<typeof encodeRound>;
    authors: FundingExampleAuthors;
    days: number;
  },
) => {
  const { organizationId, snapshot, authors, days } = options;
  const [original] = snapshot.criteriaHistory;
  if (!original) {
    throw new Error("The example round needs its first criteria version.");
  }
  const finalBudget = decodeRound(snapshot).budget;
  if (!finalBudget) {
    throw new Error("The example round needs a budget.");
  }
  const common = { organizationId, actorUserId: authors.preparedByUserId };
  const cut = await recordPreparedRoundChange(db, {
    ...common,
    round: decodeRound({
      ...snapshot,
      budget: encodeMoney(exampleRoundChanges.budget.before),
      criteriaVersion: original.version,
      criteria: original.criteria,
      criteriaHistory: [original],
    }),
    change: {
      section: "budget",
      amount: toDecimal(finalBudget),
      reason: exampleRoundChanges.budget.reason,
    },
    recordedAt: shiftInstant(new Date(exampleRoundChanges.budget.recordedAt), days),
  });
  const revised = await recordPreparedRoundChange(db, {
    ...common,
    round: cut,
    change: {
      section: "criteria",
      criteria: snapshot.criteria.map((criterion) => ({
        id: criterion.id,
        title: criterion.title,
        description: criterion.description ?? "",
      })),
    },
    recordedAt: shiftInstant(new Date(exampleRoundChanges.criteria.recordedAt), days),
  });
  if (JSON.stringify(encodeRound(revised)) !== JSON.stringify(snapshot)) {
    throw new Error("The replayed round history must end at the prepared round.");
  }
};

/**
 * Seed authored fictional history, never attribute prepared work to the visitor. Prepared dates
 * move with `seededAt`, so the history has happened and the committee meeting is still ahead.
 */
export const seedFundingExample = async (
  db: Transaction,
  organizationId: string,
  managerUserId: string,
  authors: FundingExampleAuthors,
  seededAt = new Date(),
) => {
  const days = exampleDayOffset(exampleRound.snapshotDate, seededAt);
  const example = getExampleRound(seededAt);
  const ids = await fundingExampleIds(organizationId);
  const people = example.applications.flatMap((application) => [
    ...(application.contactId
      ? [
          {
            id: application.contactId,
            name: application.submission?.contact ?? "",
            email: application.submission?.contactEmail,
          },
        ]
      : []),
    ...[...application.reviews.requests, ...application.reviews.assessments].map((review) => ({
      id: review.contactId,
      name: review.reviewer,
    })),
  ]);
  const contactIds = await seedExampleContacts(db, organizationId, people);
  const { applications: items } = encodeRoundOverview(example);
  const snapshot = encodeRound({ ...example, id: ids.roundId });
  await insertPreparedRound(db, { organizationId, managerUserId, snapshot });
  await seedRoundHistory(db, { organizationId, snapshot, authors, days });

  for (const [position, application] of items.entries()) {
    await seedExampleApplication(db, {
      organizationId,
      roundId: ids.roundId,
      authors,
      position,
      example,
      application,
      ids,
      contactIds,
      days,
    });
  }
};

const originalWorkshopMaterial = (
  example: ReturnType<typeof getExampleRound>,
  content: ReturnType<typeof encodeRoundOverview>["applications"][number],
  days: number,
) => {
  const source = example.applications.find((item) => item.id === workshopApplication);
  if (!source?.submission) {
    throw new Error("Missing Workshop Saturdays example submission.");
  }
  return applicationRecordSchema.parse({
    ...source,
    id: content.id,
    version: 1,
    requested: exampleWorkshopOriginalRequest,
    contactId: content.contactId,
    reviews: {
      ...content.reviews,
      requests: content.reviews.requests.filter((request) => request.applicationVersion === 1),
    },
    summary: "12 group repair workshops, with 27 expressions of interest and a free venue.",
    submission: {
      ...source.submission,
      version: 1,
      submittedOn: shiftCalendarDate("2027-01-08", days),
      answers: source.submission.answers.map((answer) =>
        answer.question === "Revised venue and funding request"
          ? {
              ...answer,
              question: "Venue and funding request",
              response:
                "A free venue is available for our 12 workshops. We request €18,000 for facilitators, coordination, materials and participant support.",
            }
          : answer.question === "Submitted budget breakdown (EUR)"
            ? {
                ...answer,
                response: answer.response
                  .split("\n")
                  .filter((line) => !line.startsWith("Replacement venue"))
                  .join("\n"),
              }
            : answer,
      ),
    },
    evidence: [
      {
        version: 1,
        passage:
          "We request €18,000 for 12 workshops. A free venue is available and 27 people have expressed interest.",
      },
    ],
    managerRecommendation: null,
    attention: [],
  });
};

/** Called only while the organizations module holds an expired-demo lock. */
export const removeDemoFunding = (db: Transaction, organizationId: string) =>
  deleteDemoFunding(db, organizationId);
