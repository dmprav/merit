import { randomUUID } from "node:crypto";

import { encodeApplicationMaterial } from "@merit/applications/domain";
import { recordApplicationChange } from "@merit/applications/server/demo";
import { ensureInactiveUser } from "@merit/auth/server";
import { seedExampleContacts } from "@merit/contacts/server/demo";
import { sha256Hex } from "@merit/crypto";
import type { Database, Transaction } from "@merit/db";
import { encodeMoney, toDecimal } from "@merit/money";
import { insertDemoAiReview } from "@merit/reviews/server/demo";
import { decodeRound, encodeRound } from "@merit/rounds/domain";
import { insertPreparedRound, recordPreparedRoundChange } from "@merit/rounds/server/demo";

import { decodeApplication, encodeRoundOverview } from "../domain/encoding";
import { exampleWorkshopMaterialRecordedAt } from "../examples/applications/example-workshop-saturdays";
import {
  exampleWorkshopOriginalMaterial,
  exampleWorkshopPdfs,
} from "../examples/applications/example-workshop-versions";
import { shiftInstant } from "../examples/dated-example";
import { demoGuideCandidatesFor } from "../examples/demo-guide";
import {
  exampleEndedConditionsConfirmed,
  exampleEndedDecisionHistory,
  exampleEndedRound,
  exampleEndedRoundEndedAt,
} from "../examples/ended-round/example-ended-round";
import { exampleAiReviewProvider, exampleAiReviews } from "../examples/example-ai-reviews";
import {
  exampleDecisionHistory,
  exampleRound,
  exampleRoundChanges,
} from "../examples/example-data";
import { exampleApplications } from "../examples/example-labels";
import {
  datedExampleOverview,
  exampleDating,
  getExampleRound,
} from "../examples/get-example-round";
import { datedDecisions, examplePeople, seededContent } from "../examples/seeding/seeded-example";
import {
  closeExampleRound,
  deleteDemoFunding,
  insertExampleApplication,
} from "./persistence/commands/demo";

export const exampleSeedVersion = 7;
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
      [...example.applications, ...exampleEndedRound.applications].map(
        async (application) => [application.id, await id(application.id)] as const,
      ),
    ),
  );
  return {
    roundId: await id(example.id),
    endedRoundId: await id(exampleEndedRound.id),
    applications,
  };
};

type FundingExampleIds = Awaited<ReturnType<typeof fundingExampleIds>>;

type ContactIds = Awaited<ReturnType<typeof seedExampleContacts>>;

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
  await insertDemoAiReview(db, {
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

const seedExampleApplication = async (
  db: Transaction,
  options: {
    organizationId: string;
    roundId: string;
    authors: FundingExampleAuthors;
    position: number;
    example: ReturnType<typeof getExampleRound>;
    application: ReturnType<typeof encodeRoundOverview>["applications"][number];
    ids: FundingExampleIds;
    contactIds: ContactIds;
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
  const seeded = seededContent(application, ids.applications, contactIds);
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
    ...datedDecisions(exampleDecisionHistory, application.id, days),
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
 * Last year's round as Dana Reed left it: three decided applications, one deferral amended to
 * Fund, the pitch-booking condition confirmed, and the round ended two weeks after its committee.
 * Each step is dated and replayed through the rules a person's save meets.
 */
const seedEndedExampleRound = async (
  db: Transaction,
  options: {
    organizationId: string;
    managerUserId: string;
    authors: FundingExampleAuthors;
    ids: FundingExampleIds;
    contactIds: ContactIds;
    dating: ReturnType<typeof exampleDating>;
  },
) => {
  const { organizationId, authors, ids, dating } = options;
  const roundId = ids.endedRoundId;
  const example = datedExampleOverview(exampleEndedRound, dating);
  const snapshot = encodeRound({ ...example, id: roundId });
  await insertPreparedRound(db, { organizationId, managerUserId: options.managerUserId, snapshot });
  for (const [position, application] of encodeRoundOverview(example).applications.entries()) {
    await insertExampleApplication(db, {
      organizationId,
      roundId,
      position,
      snapshot: seededContent(application, ids.applications, options.contactIds),
      ...datedDecisions(exampleEndedDecisionHistory, application.id, dating.days),
      recordedByUserId: authors.intakeByUserId,
      preparedByUserId: authors.preparedByUserId,
    });
  }

  const confirmed = ids.applications[exampleEndedConditionsConfirmed.applicationId];
  if (!confirmed) {
    throw new Error("Missing seeded ID for the ended round's conditional award.");
  }

  const at = (instant: string) => shiftInstant(new Date(instant), dating.days);

  await closeExampleRound(db, {
    organizationId,
    roundId,
    actorUserId: authors.preparedByUserId,
    confirmed: { caseId: confirmed, confirmedAt: at(exampleEndedConditionsConfirmed.confirmedAt) },
    endedAt: at(exampleEndedRoundEndedAt),
  });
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
  const dating = exampleDating(seededAt);
  const { days } = dating;
  const example = getExampleRound(seededAt);
  const ids = await fundingExampleIds(organizationId);
  const contactIds = await seedExampleContacts(
    db,
    organizationId,
    examplePeople([exampleEndedRound, example]),
  );
  await seedEndedExampleRound(db, {
    organizationId,
    managerUserId,
    authors,
    ids,
    contactIds,
    dating,
  });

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
