import { and, desc, eq, inArray, sql } from "drizzle-orm";

import { materialVersionSchema } from "@merit/applications/domain";
import { applicationCases } from "@merit/applications/schema";
import { readMaterialVersionRecord } from "@merit/applications/scope";
import { decodeProvenanceColumns, encodeProvenanceColumns, type Provenance } from "@merit/auth";
import type { Database, Transaction } from "@merit/db";
import { readAssistantConsent } from "@merit/organizations/scope";
import { criteriaVersionSchema, reviewCriteriaSchema } from "@merit/rounds/domain";
import { fundingRounds } from "@merit/rounds/schema";
import {
  criteriaVersionKey,
  readCriteriaByVersionsMap,
  readRoundCriteria,
} from "@merit/rounds/scope";

import {
  aiQuestionLabels,
  aiReviewSchema,
  wholeApplicationTitle,
  type AiReviewRecord,
} from "../../domain/ai-review";
import { aiReviewEntry } from "../../domain/ai-review";
import type { AiReviewOutput } from "../../domain/ai-review";
import type { ReviewBasis } from "../../domain/basis";
import {
  aiReviewCitations,
  aiReviewItems,
  aiReviewQuestions,
  aiReviewSections,
  aiReviews,
} from "./schema";

/** Pin only the source versions at acceptance; the worker loads their contents when it claims the run. */
export const readAiReviewVersions = async (
  db: Transaction,
  organizationId: string,
  caseId: string,
) =>
  (
    await db
      .select({
        roundId: applicationCases.roundId,
        applicationVersion: applicationCases.materialVersion,
        criteriaVersion: fundingRounds.criteriaVersion,
      })
      .from(applicationCases)
      .innerJoin(
        fundingRounds,
        and(
          eq(fundingRounds.organizationId, applicationCases.organizationId),
          eq(fundingRounds.id, applicationCases.roundId),
        ),
      )
      .where(
        and(eq(applicationCases.organizationId, organizationId), eq(applicationCases.id, caseId)),
      )
  )[0];

/** Whether the workspace has agreed to send application material to the AI provider. */
export const readAiReviewConsent = (db: Database, organizationId: string) =>
  readAssistantConsent(db, organizationId);

/** The application version and round criteria a saved run is compared with now. */
export const readCurrentAiReviewBasis = async (
  db: Transaction,
  organizationId: string,
  caseId: string,
): Promise<ReviewBasis | undefined> => {
  const [row] = await db
    .select({ roundId: applicationCases.roundId, version: applicationCases.materialVersion })
    .from(applicationCases)
    .where(
      and(eq(applicationCases.organizationId, organizationId), eq(applicationCases.id, caseId)),
    );
  const round = row && (await readRoundCriteria(db, organizationId, row.roundId));
  return row && round
    ? {
        applicationVersion: materialVersionSchema.parse(row.version),
        criteriaVersion: criteriaVersionSchema.parse(round.criteriaVersion),
        criteria: reviewCriteriaSchema.parse(round.criteria),
      }
    : undefined;
};

type NewAiReview = {
  organizationId: string;
  runId: string;
  caseId: string;
  applicationVersion: number;
  roundId: string;
  criteriaVersion: number;
  provider: string;
  model: string;
  runBy: { userId: string; name: string };
  provenance: Provenance;
  /** Section titles in output order; null criterion IDs take the whole-application title. */
  titles: string[];
  output: AiReviewOutput;
  recordedAt?: Date;
};

/**
 * PostgreSQL accepts at most 65,535 bind parameters in one statement. The widest row here has
 * seven columns, so a batch of this many rows stays well within it.
 */
const insertBatchRows = 5000;

/** Insert rows in bounded batches within the caller's transaction; one statement when they are few. */
const insertInBatches = async <Row>(rows: Row[], insert: (batch: Row[]) => Promise<unknown>) => {
  for (let start = 0; start < rows.length; start += insertBatchRows) {
    await insert(rows.slice(start, start + insertBatchRows));
  }
};

/** Sections, items, citations and questions of one run. */
const insertContent = async (
  db: Transaction,
  organizationId: string,
  aiReviewId: string,
  titles: string[],
  output: AiReviewOutput,
) => {
  await insertInBatches(
    output.criteria.map((section, ordinal) => ({
      organizationId,
      aiReviewId,
      ordinal,
      criterionId: section.criterionId,
      criterionTitle: titles[ordinal] ?? wholeApplicationTitle,
    })),
    (batch) => db.insert(aiReviewSections).values(batch),
  );
  const items = output.criteria.flatMap((section, sectionOrdinal) =>
    (
      [
        ["claim", section.claims.map((claim) => claim.text)],
        ["gap", section.gaps],
        ["strength", section.strengths],
        ["weakness", section.weaknesses],
        ["concern", section.concerns],
      ] as const
    ).flatMap(([kind, texts]) =>
      texts.map((text, ordinal) => ({
        organizationId,
        aiReviewId,
        sectionOrdinal,
        kind,
        ordinal,
        text,
      })),
    ),
  );
  await insertInBatches(items, (batch) => db.insert(aiReviewItems).values(batch));
  const citations = output.criteria.flatMap((section, sectionOrdinal) =>
    section.claims.flatMap((claim, itemOrdinal) =>
      claim.citations.map((citation, ordinal) => ({
        organizationId,
        aiReviewId,
        sectionOrdinal,
        itemOrdinal,
        ordinal,
        source: citation.source,
        quote: citation.quote,
        part: citation.part,
      })),
    ),
  );
  await insertInBatches(citations, (batch) => db.insert(aiReviewCitations).values(batch));
  await insertInBatches(
    output.questions.map((text, ordinal) => ({ organizationId, aiReviewId, ordinal, text })),
    (batch) => db.insert(aiReviewQuestions).values(batch),
  );
};

/** The saved run with this identity, wherever it was saved. */
export const readAiReviewByRun = async (db: Transaction, organizationId: string, runId: string) => {
  const [row] = await db
    .select({ id: aiReviews.id, caseId: aiReviews.caseId })
    .from(aiReviews)
    .where(and(eq(aiReviews.organizationId, organizationId), eq(aiReviews.runId, runId)));
  return row;
};

/**
 * Insert one run with its sections, items, citations and questions under the caller's
 * transaction. A run whose identity is already saved, by a concurrent duplicate, inserts nothing
 * and answers undefined.
 */
export const insertAiReview = async (db: Transaction, value: NewAiReview) => {
  const { output, organizationId } = value;
  const provenance = encodeProvenanceColumns(value.provenance);
  const [saved] = await db
    .insert(aiReviews)
    .values({
      organizationId,
      runId: value.runId,
      caseId: value.caseId,
      applicationVersion: value.applicationVersion,
      roundId: value.roundId,
      criteriaVersion: value.criteriaVersion,
      provider: value.provider,
      model: value.model,
      runByUserId: value.runBy.userId,
      runByName: value.runBy.name,
      provenanceInterface: provenance.interfaceValue,
      provenanceClientId: provenance.clientId,
      // A live run is stamped when it is inserted, after the case lock, so history order is commit
      // order; `now()` would be the transaction's start. A prepared example keeps its own date.
      recordedAt: value.recordedAt ?? sql`clock_timestamp()`,
      position: output.position,
      amountMinorUnits: output.amount.minorUnits,
      amountCurrency: output.amount.currency,
      reasoning: output.reasoning,
    })
    .onConflictDoNothing({ target: [aiReviews.organizationId, aiReviews.runId] })
    .returning({ id: aiReviews.id });
  if (!saved) {
    return undefined;
  }
  const aiReviewId = saved.id;

  await insertContent(db, organizationId, aiReviewId, value.titles, output);
  return aiReviewId;
};

type SavedContent = {
  sections: (typeof aiReviewSections.$inferSelect)[];
  items: (typeof aiReviewItems.$inferSelect)[];
  citations: (typeof aiReviewCitations.$inferSelect)[];
};

/** One run's sections in order, each citation labelled with its question as the version the run read worded it. */
const savedSections = (
  { sections, items, citations }: SavedContent,
  labels: ReadonlyMap<string, string> | undefined,
) =>
  sections
    .toSorted((left, right) => left.ordinal - right.ordinal)
    .map((section) => {
      const texts = (kind: (typeof items)[number]["kind"]) =>
        items
          .filter((item) => item.sectionOrdinal === section.ordinal && item.kind === kind)
          .toSorted((left, right) => left.ordinal - right.ordinal);

      return {
        criterionId: section.criterionId,
        title: section.criterionTitle,
        claims: texts("claim").map((claim) => ({
          text: claim.text,
          citations: citations
            .filter(
              (citation) =>
                citation.sectionOrdinal === section.ordinal &&
                citation.itemOrdinal === claim.ordinal,
            )
            .toSorted((left, right) => left.ordinal - right.ordinal)
            .map(({ source, quote, part }) => ({
              source,
              quote,
              part,
              label: labels?.get(source) ?? null,
            })),
        })),
        gaps: texts("gap").map((item) => item.text),
        strengths: texts("strength").map((item) => item.text),
        weaknesses: texts("weakness").map((item) => item.text),
        concerns: texts("concern").map((item) => item.text),
      };
    });

/** The runs of one application as saved records, each with the criteria content it was written against. */
const loadRecords = async (
  db: Database,
  caseId: string,
  rows: (typeof aiReviews.$inferSelect)[],
): Promise<AiReviewRecord[]> => {
  if (rows.length === 0) {
    return [];
  }
  const ids = rows.map((row) => row.id);
  const [sections, items, citations, questions, criteriaMap] = await Promise.all([
    db.select().from(aiReviewSections).where(inArray(aiReviewSections.aiReviewId, ids)),
    db.select().from(aiReviewItems).where(inArray(aiReviewItems.aiReviewId, ids)),
    db.select().from(aiReviewCitations).where(inArray(aiReviewCitations.aiReviewId, ids)),
    db.select().from(aiReviewQuestions).where(inArray(aiReviewQuestions.aiReviewId, ids)),
    readCriteriaByVersionsMap(
      db,
      rows.map((row) => ({ roundId: row.roundId, version: row.criteriaVersion })),
    ),
  ]);

  const versions = [...new Set(rows.map((row) => row.applicationVersion))];
  // Decode each material version once, not once per citation.
  const labelsByVersion = new Map(
    await Promise.all(
      versions.map(async (version) => {
        const content = (await readMaterialVersionRecord(db, caseId, version))?.content;
        return [version, content === undefined ? undefined : aiQuestionLabels(content)] as const;
      }),
    ),
  );

  return rows.map((row) => {
    const mine = <T extends { aiReviewId: string }>(values: T[]) =>
      values.filter((value) => value.aiReviewId === row.id);

    const criteria = savedSections(
      { sections: mine(sections), items: mine(items), citations: mine(citations) },
      labelsByVersion.get(row.applicationVersion),
    );
    const review = aiReviewSchema.parse({
      id: row.id,
      applicationVersion: row.applicationVersion,
      criteriaVersion: row.criteriaVersion,
      provider: row.provider,
      model: row.model,
      runBy: { userId: row.runByUserId, name: row.runByName },
      provenance: decodeProvenanceColumns(row.provenanceInterface, row.provenanceClientId),
      recordedAt: row.recordedAt.toISOString(),
      position: row.position,
      amount: { minorUnits: row.amountMinorUnits, currency: row.amountCurrency },
      reasoning: row.reasoning,
      criteria,
      questions: mine(questions)
        .toSorted((left, right) => left.ordinal - right.ordinal)
        .map((question) => question.text),
    });
    return {
      ...review,
      recordedCriteria:
        criteriaMap.get(criteriaVersionKey(row.roundId, row.criteriaVersion)) ?? null,
    };
  });
};

/** Every run for one application, newest first, with the criteria content each was written against. */
export const readAiReviewRecords = async (
  db: Database,
  organizationId: string,
  caseId: string,
): Promise<AiReviewRecord[]> =>
  loadRecords(
    db,
    caseId,
    await db
      .select()
      .from(aiReviews)
      .where(and(eq(aiReviews.organizationId, organizationId), eq(aiReviews.caseId, caseId)))
      .orderBy(desc(aiReviews.recordedAt), desc(aiReviews.id)),
  );

/** One saved run of an application by its ID, without reading the application's other runs. */
const readAiReviewRecord = async (
  db: Database,
  organizationId: string,
  caseId: string,
  id: string,
): Promise<AiReviewRecord | undefined> => {
  const rows = await db
    .select()
    .from(aiReviews)
    .where(
      and(
        eq(aiReviews.organizationId, organizationId),
        eq(aiReviews.caseId, caseId),
        eq(aiReviews.id, id),
      ),
    );
  return (await loadRecords(db, caseId, rows))[0];
};

/**
 * What the newest saved run of an application was based on, for its freshness alone: one row and
 * the criteria content it was written against, however many runs came before it.
 */
export const readLatestAiReviewBasis = async (
  db: Database,
  organizationId: string,
  caseId: string,
): Promise<ReviewBasis | undefined> => {
  const [row] = await db
    .select({
      roundId: aiReviews.roundId,
      applicationVersion: aiReviews.applicationVersion,
      criteriaVersion: aiReviews.criteriaVersion,
    })
    .from(aiReviews)
    .where(and(eq(aiReviews.organizationId, organizationId), eq(aiReviews.caseId, caseId)))
    .orderBy(desc(aiReviews.recordedAt), desc(aiReviews.id))
    .limit(1);
  if (!row) {
    return undefined;
  }
  const criteria = await readCriteriaByVersionsMap(db, [
    { roundId: row.roundId, version: row.criteriaVersion },
  ]);
  return {
    applicationVersion: materialVersionSchema.parse(row.applicationVersion),
    criteriaVersion: criteriaVersionSchema.parse(row.criteriaVersion),
    criteria: criteria.get(criteriaVersionKey(row.roundId, row.criteriaVersion)) ?? null,
  };
};

/** One saved run as the caller reads it, with its freshness against the application now. */
const readSavedEntry = async (
  tx: Transaction,
  organizationId: string,
  caseId: string,
  id: string,
) => {
  const current = await readCurrentAiReviewBasis(tx, organizationId, caseId);
  const saved = await readAiReviewRecord(tx, organizationId, caseId, id);
  if (!current || !saved) {
    throw new Error("The saved AI review could not be read.");
  }
  return aiReviewEntry(saved, current);
};

/**
 * The review this run's identity already saved, if any. Another application's run identity is not
 * this run's to reuse.
 */
export const readSavedRun = async (
  tx: Transaction,
  organizationId: string,
  request: { publicId: string; runId: string },
) => {
  const saved = await readAiReviewByRun(tx, organizationId, request.runId);
  if (!saved) {
    return undefined;
  }
  return saved.caseId === request.publicId
    ? ({
        status: "ok",
        run: {
          runId: request.runId,
          state: "saved",
          review: await readSavedEntry(tx, organizationId, request.publicId, saved.id),
        },
      } as const)
    : ({ status: "not_found" } as const);
};
