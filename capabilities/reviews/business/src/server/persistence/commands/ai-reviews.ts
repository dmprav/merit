import { and, desc, eq, sql } from "drizzle-orm";

import { materialVersionSchema } from "@merit/applications/domain";
import { applicationCases } from "@merit/applications/schema";
import { encodeProvenanceColumns } from "@merit/auth/persistence";
import type { Database, Transaction } from "@merit/db";
import type { Provenance } from "@merit/identity";
import { readAssistantConsent } from "@merit/organizations/scope";
import { criteriaVersionSchema } from "@merit/rounds/domain";
import { fundingRounds } from "@merit/rounds/schema";
import { criteriaVersionKey, readCriteriaByVersionsMap } from "@merit/rounds/scope";

import { wholeApplicationTitle, type AiReviewOutput } from "../../../domain/ai-review/ai-review";
import type { ReviewBasis } from "../../../domain/basis";
import {
  aiReviewCitations,
  aiReviewItems,
  aiReviewQuestions,
  aiReviewSections,
  aiReviews,
} from "../schema";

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
