import { and, desc, eq, inArray } from "drizzle-orm";

import { materialVersionSchema } from "@merit/applications/domain";
import { applicationCases } from "@merit/applications/schema";
import { readMaterialVersionRecord } from "@merit/applications/scope";
import { decodeProvenanceColumns } from "@merit/auth/persistence";
import type { Database, Transaction } from "@merit/db";
import { criteriaVersionSchema, reviewCriteriaSchema } from "@merit/rounds/domain";
import {
  criteriaVersionKey,
  readCriteriaByVersionsMap,
  readRoundCriteria,
} from "@merit/rounds/scope";

import {
  aiQuestionLabels,
  aiReviewSchema,
  type AiReviewRecord,
} from "../../domain/ai-review/ai-review";
import { aiReviewEntry } from "../../domain/ai-review/ai-review";
import type { ReviewBasis } from "../../domain/basis";
import {
  aiReviewCitations,
  aiReviewItems,
  aiReviewQuestions,
  aiReviewSections,
  aiReviews,
} from "./schema";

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

/** The saved run with this identity, wherever it was saved. */
export const readAiReviewByRun = async (db: Transaction, organizationId: string, runId: string) => {
  const [row] = await db
    .select({ id: aiReviews.id, caseId: aiReviews.caseId })
    .from(aiReviews)
    .where(and(eq(aiReviews.organizationId, organizationId), eq(aiReviews.runId, runId)));
  return row;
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

const readSavedContent = (db: Database, organizationId: string, ids: string[]) =>
  Promise.all([
    db
      .select()
      .from(aiReviewSections)
      .where(
        and(
          eq(aiReviewSections.organizationId, organizationId),
          inArray(aiReviewSections.aiReviewId, ids),
        ),
      ),
    db
      .select()
      .from(aiReviewItems)
      .where(
        and(
          eq(aiReviewItems.organizationId, organizationId),
          inArray(aiReviewItems.aiReviewId, ids),
        ),
      ),
    db
      .select()
      .from(aiReviewCitations)
      .where(
        and(
          eq(aiReviewCitations.organizationId, organizationId),
          inArray(aiReviewCitations.aiReviewId, ids),
        ),
      ),
    db
      .select()
      .from(aiReviewQuestions)
      .where(
        and(
          eq(aiReviewQuestions.organizationId, organizationId),
          inArray(aiReviewQuestions.aiReviewId, ids),
        ),
      ),
  ]);

/** The runs of one application as saved records, each with the criteria content it was written against. */
const loadRecords = async (
  db: Database,
  organizationId: string,
  caseId: string,
  rows: (typeof aiReviews.$inferSelect)[],
): Promise<AiReviewRecord[]> => {
  if (rows.length === 0) {
    return [];
  }
  const ids = rows.map((row) => row.id);
  const [[sections, items, citations, questions], criteriaMap] = await Promise.all([
    readSavedContent(db, organizationId, ids),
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
    organizationId,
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
  return (await loadRecords(db, organizationId, caseId, rows))[0];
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
