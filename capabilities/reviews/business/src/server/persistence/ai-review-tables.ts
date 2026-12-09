import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { applicationCases, materialVersions } from "@merit/applications/schema";
import { appUsers } from "@merit/auth/schema";
import {
  enumCheck,
  moneyMinorUnits,
  nonBlankCheck,
  nonNegativeCheck,
  positiveCheck,
  provenanceCheck,
  recordedAt,
  sqlStringList,
  uuidPk,
} from "@merit/db/schema";
import { providerAdmissions } from "@merit/organizations/schema";
import { criteriaVersions } from "@merit/rounds/schema";

import {
  aiCitationAnswerParts,
  aiCitationFieldSources,
} from "../../domain/ai-review/ai-review-contract";
import { assessmentPositions, zeroAmountAssessmentPositions } from "../../domain/review-state";

const activeAiReviewRunStates = ["queued", "running"] as const;
const aiReviewRunStates = [
  ...activeAiReviewRunStates,
  "saved",
  "failed",
  "cancelled",
  "unconfirmed",
] as const;

/** A requested review pins immutable source versions before any provider work is dispatched. */
export const aiReviewRuns = pgTable(
  "ai_review_runs",
  {
    organizationId: text("organization_id").notNull(),
    runId: uuid("run_id").notNull(),
    caseId: text("case_id").notNull(),
    roundId: text("round_id").notNull(),
    applicationVersion: integer("application_version").notNull(),
    criteriaVersion: integer("criteria_version").notNull(),
    userId: text("user_id").notNull(),
    provenanceInterface: text("provenance_interface").notNull(),
    provenanceClientId: text("provenance_client_id"),
    provider: text().notNull(),
    model: text().notNull(),
    state: text({ enum: aiReviewRunStates }).notNull(),
    retryAt: timestamp("retry_at", { withTimezone: true }),
    recordedAt: recordedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.runId] }),
    // Keep saved output and leases under the same case when a run is deleted.
    unique("ai_review_runs_case_key").on(t.organizationId, t.runId, t.caseId),
    foreignKey({
      name: "ai_review_runs_case_fk",
      columns: [t.organizationId, t.roundId, t.caseId],
      foreignColumns: [
        applicationCases.organizationId,
        applicationCases.roundId,
        applicationCases.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "ai_review_runs_material_fk",
      columns: [t.caseId, t.applicationVersion],
      foreignColumns: [materialVersions.caseId, materialVersions.version],
    }),
    foreignKey({
      name: "ai_review_runs_criteria_fk",
      columns: [t.roundId, t.criteriaVersion],
      foreignColumns: [criteriaVersions.roundPublicId, criteriaVersions.version],
    }),
    index("ai_review_runs_case_idx").on(t.organizationId, t.caseId, t.recordedAt.desc()),
    index("ai_review_runs_round_idx").on(t.organizationId, t.roundId, t.caseId),
    index("ai_review_runs_material_idx").on(t.caseId, t.applicationVersion),
    index("ai_review_runs_criteria_idx").on(t.roundId, t.criteriaVersion),
    index("ai_review_runs_active_idx")
      .on(t.organizationId, t.runId)
      .where(sql`${t.state} in (${sqlStringList(activeAiReviewRunStates, sql`,`)})`),
    index("ai_review_runs_active_actor_idx")
      .on(t.userId)
      .where(sql`${t.state} in (${sqlStringList(activeAiReviewRunStates, sql`,`)})`),
    nonBlankCheck("ai_review_runs_provider_check", t.provider),
    nonBlankCheck("ai_review_runs_model_check", t.model),
    positiveCheck("ai_review_runs_application_version_check", t.applicationVersion),
    positiveCheck("ai_review_runs_criteria_version_check", t.criteriaVersion),
    enumCheck("ai_review_runs_state_check", t.state, aiReviewRunStates),
    provenanceCheck("ai_review_runs_provenance_check", t.provenanceInterface, t.provenanceClientId),
  ],
).enableRLS();

/** A saved AI review run. Immutable: runs are never edited, and removed only with their application (when an in-preparation application is deleted) or their workspace. */
export const aiReviews = pgTable(
  "ai_reviews",
  {
    id: uuidPk(),
    organizationId: text("organization_id").notNull(),
    // The identity of one run, so a retry of the same run returns its saved review.
    runId: uuid("run_id").notNull(),
    caseId: text("case_id").notNull(),
    applicationVersion: integer("application_version").notNull(),
    roundId: text("round_id").notNull(),
    criteriaVersion: integer("criteria_version").notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    runByUserId: text("run_by_user_id").notNull(),
    runByName: text("run_by_name").notNull(),
    provenanceInterface: text("provenance_interface").notNull(),
    provenanceClientId: text("provenance_client_id"),
    recordedAt: recordedAt(),
    position: text().notNull(),
    amountMinorUnits: moneyMinorUnits("amount_minor_units").notNull(),
    amountCurrency: text("amount_currency").$type<"EUR">().notNull(),
    reasoning: text().notNull(),
  },
  (t) => [
    foreignKey({
      name: "ai_reviews_case_fk",
      columns: [t.organizationId, t.roundId, t.caseId],
      foreignColumns: [
        applicationCases.organizationId,
        applicationCases.roundId,
        applicationCases.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "ai_reviews_run_fk",
      columns: [t.organizationId, t.runId, t.caseId],
      foreignColumns: [aiReviewRuns.organizationId, aiReviewRuns.runId, aiReviewRuns.caseId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.caseId, t.applicationVersion],
      foreignColumns: [materialVersions.caseId, materialVersions.version],
    }),
    foreignKey({
      columns: [t.roundId, t.criteriaVersion],
      foreignColumns: [criteriaVersions.roundPublicId, criteriaVersions.version],
    }),
    unique("ai_reviews_run_key").on(t.organizationId, t.runId),
    index("ai_reviews_run_idx").on(t.organizationId, t.runId, t.caseId),
    // The target of the children's tenant-scoped foreign keys.
    unique("ai_reviews_organization_id_id_key").on(t.organizationId, t.id),
    index("ai_reviews_case_idx").on(t.organizationId, t.caseId, t.recordedAt.desc()),
    index("ai_reviews_round_idx").on(t.organizationId, t.roundId, t.caseId),
    index("ai_reviews_application_idx").on(t.caseId, t.applicationVersion),
    index("ai_reviews_criteria_idx").on(t.roundId, t.criteriaVersion),
    positiveCheck("ai_reviews_application_version_check", t.applicationVersion),
    positiveCheck("ai_reviews_criteria_version_check", t.criteriaVersion),
    nonBlankCheck("ai_reviews_provider_check", t.provider),
    nonBlankCheck("ai_reviews_model_check", t.model),
    enumCheck("ai_reviews_position_check", t.position, assessmentPositions),
    check(
      "ai_reviews_amount_check",
      sql`${t.amountMinorUnits} >= 0 and ${t.amountMinorUnits} <> 'NaN' and ${t.amountCurrency} = 'EUR'`,
    ),
    check(
      "ai_reviews_position_amount_check",
      sql`(${t.position} in (${sqlStringList(zeroAmountAssessmentPositions)})) = (${t.amountMinorUnits} = 0)`,
    ),
    check(
      "ai_reviews_reasoning_check",
      sql`length(btrim(${t.reasoning})) > 0 and length(${t.reasoning}) <= 20000`,
    ),
    // Both columns are NOT NULL, so a run always records who ran it; the helper rejects the rest.
    provenanceCheck("ai_reviews_provenance_check", t.provenanceInterface, t.provenanceClientId),
  ],
).enableRLS();

/**
 * One live provider call for an AI review run. The row exists only while the call is in
 * flight; the review itself stays in `ai_reviews`. Removing the application removes the lease.
 */
export const aiReviewRunLeases = pgTable(
  "ai_review_run_leases",
  {
    organizationId: text("organization_id").notNull(),
    runId: uuid("run_id").notNull(),
    caseId: text("case_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => appUsers.id),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull(),
    // A leftover lease disappears with its admission when calls older than a day are pruned.
    admissionId: uuid("admission_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.runId] }),
    foreignKey({
      name: "ai_review_run_leases_run_fk",
      columns: [t.organizationId, t.runId, t.caseId],
      foreignColumns: [aiReviewRuns.organizationId, aiReviewRuns.runId, aiReviewRuns.caseId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.caseId],
      foreignColumns: [applicationCases.organizationId, applicationCases.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.admissionId],
      foreignColumns: [providerAdmissions.organizationId, providerAdmissions.id],
    }).onDelete("cascade"),
    index("ai_review_run_leases_case_idx").on(t.organizationId, t.caseId),
    index("ai_review_run_leases_run_idx").on(t.organizationId, t.runId, t.caseId),
    index("ai_review_run_leases_user_idx").on(t.userId),
    unique("ai_review_run_leases_admission_key").on(t.organizationId, t.admissionId),
  ],
).enableRLS();

export const aiReviewSections = pgTable(
  "ai_review_sections",
  {
    organizationId: text("organization_id").notNull(),
    aiReviewId: uuid("ai_review_id").notNull(),
    ordinal: integer().notNull(),
    // Null stands for the whole application, when the round has no criteria.
    criterionId: uuid("criterion_id"),
    criterionTitle: text("criterion_title").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.aiReviewId, t.ordinal] }),
    foreignKey({
      name: "ai_review_sections_review_fk",
      columns: [t.organizationId, t.aiReviewId],
      foreignColumns: [aiReviews.organizationId, aiReviews.id],
    }).onDelete("cascade"),
    nonNegativeCheck("ai_review_sections_ordinal_check", t.ordinal),
    nonBlankCheck("ai_review_sections_title_check", t.criterionTitle),
    check("ai_review_sections_title_length_check", sql`length(${t.criterionTitle}) <= 200`),
  ],
).enableRLS();

const itemKinds = ["claim", "gap", "strength", "weakness", "concern"] as const;

export const aiReviewItems = pgTable(
  "ai_review_items",
  {
    organizationId: text("organization_id").notNull(),
    aiReviewId: uuid("ai_review_id").notNull(),
    sectionOrdinal: integer("section_ordinal").notNull(),
    kind: text({ enum: itemKinds }).notNull(),
    ordinal: integer().notNull(),
    text: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.aiReviewId, t.sectionOrdinal, t.kind, t.ordinal] }),
    foreignKey({
      name: "ai_review_items_section_fk",
      columns: [t.organizationId, t.aiReviewId, t.sectionOrdinal],
      foreignColumns: [
        aiReviewSections.organizationId,
        aiReviewSections.aiReviewId,
        aiReviewSections.ordinal,
      ],
    }).onDelete("cascade"),
    enumCheck("ai_review_items_kind_check", t.kind, itemKinds),
    nonNegativeCheck("ai_review_items_ordinal_check", t.ordinal),
    nonBlankCheck("ai_review_items_text_check", t.text),
    check("ai_review_items_text_length_check", sql`length(${t.text}) <= 2000`),
  ],
).enableRLS();

export const aiReviewCitations = pgTable(
  "ai_review_citations",
  {
    organizationId: text("organization_id").notNull(),
    aiReviewId: uuid("ai_review_id").notNull(),
    sectionOrdinal: integer("section_ordinal").notNull(),
    // Only claims carry citations; the foreign key to the item pins the kind.
    kind: text({ enum: ["claim"] })
      .notNull()
      .default("claim"),
    itemOrdinal: integer("item_ordinal").notNull(),
    ordinal: integer().notNull(),
    source: text().notNull(),
    quote: text().notNull(),
    part: text({ enum: aiCitationAnswerParts }),
  },
  (t) => [
    primaryKey({
      columns: [t.organizationId, t.aiReviewId, t.sectionOrdinal, t.itemOrdinal, t.ordinal],
    }),
    foreignKey({
      name: "ai_review_citations_item_fk",
      columns: [t.organizationId, t.aiReviewId, t.sectionOrdinal, t.kind, t.itemOrdinal],
      foreignColumns: [
        aiReviewItems.organizationId,
        aiReviewItems.aiReviewId,
        aiReviewItems.sectionOrdinal,
        aiReviewItems.kind,
        aiReviewItems.ordinal,
      ],
    }).onDelete("cascade"),
    index("ai_review_citations_claim_idx").on(
      t.organizationId,
      t.aiReviewId,
      t.sectionOrdinal,
      t.kind,
      t.itemOrdinal,
    ),
    enumCheck("ai_review_citations_kind_check", t.kind, ["claim"]),
    nonNegativeCheck("ai_review_citations_ordinal_check", t.ordinal),
    nonBlankCheck("ai_review_citations_source_check", t.source),
    nonBlankCheck("ai_review_citations_quote_check", t.quote),
    check("ai_review_citations_quote_length_check", sql`length(${t.quote}) <= 500`),
    check(
      "ai_review_citations_part_check",
      sql`(
        ${t.source} in (${sqlStringList(aiCitationFieldSources)})
        and ${t.part} is null
      ) or (
        ${t.source} not in (${sqlStringList(aiCitationFieldSources)})
        and (${t.part} is null or ${t.part} in (${sqlStringList(aiCitationAnswerParts)}))
      )`,
    ),
  ],
).enableRLS();

export const aiReviewQuestions = pgTable(
  "ai_review_questions",
  {
    organizationId: text("organization_id").notNull(),
    aiReviewId: uuid("ai_review_id").notNull(),
    ordinal: integer().notNull(),
    text: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.aiReviewId, t.ordinal] }),
    foreignKey({
      name: "ai_review_questions_review_fk",
      columns: [t.organizationId, t.aiReviewId],
      foreignColumns: [aiReviews.organizationId, aiReviews.id],
    }).onDelete("cascade"),
    nonNegativeCheck("ai_review_questions_ordinal_check", t.ordinal),
    nonBlankCheck("ai_review_questions_text_check", t.text),
    check("ai_review_questions_text_length_check", sql`length(${t.text}) <= 2000`),
  ],
).enableRLS();
