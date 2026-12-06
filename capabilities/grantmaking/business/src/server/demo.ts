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
import { exampleDayOffset, shiftCalendarDate, shiftInstant } from "../examples/dated-example";
import { demoGuideCandidatesFor } from "../examples/demo-guide";
import { exampleAiReviewProvider, exampleAiReviews } from "../examples/example-ai-reviews";
import {
  exampleDecisionAmendments,
  exampleDecisions,
  exampleRound,
  exampleRoundChanges,
} from "../examples/example-data";
import { exampleApplications } from "../examples/example-labels";
import { exampleWorkshopMaterialRecordedAt } from "../examples/example-workshop-saturdays";
import {
  exampleWorkshopOriginalMaterial,
  exampleWorkshopPdfs,
} from "../examples/example-workshop-versions";
import { getExampleRound } from "../examples/get-example-round";
import { insertExampleApplication, deleteDemoFunding } from "./persistence/commands/demo";

export const exampleSeedVersion = 5;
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

/** The afternoon a prepared decision version was recorded, on its decision date. */
const decisionRecordedAt = (decision: { decisionDate: string }, days: number) =>
  shiftInstant(new Date(`${decision.decisionDate}T16:00:00Z`), days);

/** The afternoon the manager recorded the prepared recommendation, on the date it names. */
const recommendationRecordedAt = (content: ReturnType<typeof seededContent>) => {
  const recorded = decodeApplication(content).managerRecommendation?.recorded;
  return recorded && new Date(`${recorded.date}T12:00:00Z`);
};

/** A prepared decision dated with the rest of the example and recorded that afternoon. */
const datedDecision = (applicationId: string, days: number) => {
  const decision = exampleDecisions[applicationId];
  return (
    decision &&
    encodeDecision({
      ...decision,
      decisionDate: shiftCalendarDate(decision.decisionDate, days),
      recordedAt: decisionRecordedAt(decision, days).toISOString(),
    })
  );
};

/** The amendment to a prepared decision, dated and recorded the same way. */
const datedDecisionAmendment = (applicationId: string, days: number) => {
  const amendment = exampleDecisionAmendments[applicationId];
  if (!amendment) {
    return undefined;
  }
  const { recorder, applicationVersion: _version, ...content } = amendment;
  return {
    content: { ...content, decisionDate: shiftCalendarDate(content.decisionDate, days) },
    recorderName: recorder.name,
    recordedAt: decisionRecordedAt(amendment, days),
  };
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
  const pdfs =
    application.id === workshopApplication ? exampleWorkshopPdfs(days, randomUUID) : undefined;
  const seeded = seededContent(application, ids, contactIds);
  const content =
    pdfs && seeded.submission
      ? { ...seeded, submission: { ...seeded.submission, pdfs: pdfs.revised } }
      : seeded;
  const earlierMaterial = pdfs
    ? exampleWorkshopOriginalMaterial(example, content, pdfs.original, days)
    : undefined;
  const saved = await insertExampleApplication(db, {
    organizationId,
    roundId,
    position,
    snapshot: content,
    recommendationRecordedAt: recommendationRecordedAt(content),
    decision: datedDecision(application.id, days),
    decisionAmendment: datedDecisionAmendment(application.id, days),
    pdfs: pdfs?.files.map((file) => ({ ...file, uploaderId: authors.intakeByUserId })),
    revision: earlierMaterial ? 1 : 0,
    recordedByUserId: authors.intakeByUserId,
    preparedByUserId: authors.preparedByUserId,
    earlierMaterial: earlierMaterial
      ? [
          {
            content: encodeApplicationMaterial(earlierMaterial),
            reason: "The original request used a free venue.",
            recordedAt: shiftInstant(new Date(exampleWorkshopMaterialRecordedAt.original), days),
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
    await recordWorkshopRevision(db, {
      organizationId,
      roundId,
      publicId: saved.id,
      recordedByUserId: authors.intakeByUserId,
      before: earlierMaterial,
      after: decodeApplication(content),
      days,
    });
  }
};

/** Tomás Byrne's revision of Workshop Saturdays, as the audit event a saved revision writes. */
const recordWorkshopRevision = (
  db: Transaction,
  options: {
    organizationId: string;
    roundId: string;
    publicId: string;
    recordedByUserId: string;
    before: ReturnType<typeof exampleWorkshopOriginalMaterial>;
    after: ReturnType<typeof decodeApplication>;
    days: number;
  },
) =>
  recordApplicationChange(db, {
    organizationId: options.organizationId,
    publicId: options.publicId,
    revision: 1,
    actor: { userId: options.recordedByUserId },
    provenance: null,
    roundId: options.roundId,
    action: "revision",
    recordedAt: shiftInstant(new Date(exampleWorkshopMaterialRecordedAt.revised), options.days),
    reason: "The applicant lost the free venue and submitted a revised request.",
    before: { application: options.before, workingRevision: null },
    after: { application: options.after, workingRevision: null },
  });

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

/** Called only while the organizations module holds an expired-demo lock. */
export const removeDemoFunding = (db: Transaction, organizationId: string) =>
  deleteDemoFunding(db, organizationId);
