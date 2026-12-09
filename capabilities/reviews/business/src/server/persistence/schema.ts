import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

import { applicationCases, applicationMaterialForeignKey } from "@merit/applications/schema";
import { appUsers } from "@merit/auth/schema";
import { contacts } from "@merit/contacts/schema";
import {
  enumCheck,
  moneyMinorUnits,
  nonNegativeCheck,
  optimisticRevision,
  positiveCheck,
  provenanceCheck,
  recordedAt,
  sqlStringList,
} from "@merit/db/schema";
import { criteriaVersions } from "@merit/rounds/schema";

import {
  assessmentPositions,
  reviewClosureCauses,
  zeroAmountAssessmentPositions,
} from "../../domain/review-state";

export {
  aiReviewRuns,
  aiReviews,
  aiReviewRunLeases,
  aiReviewSections,
  aiReviewItems,
  aiReviewCitations,
  aiReviewQuestions,
} from "./ai-review-tables";

const reviewCaseForeignKey = (organizationId: AnyPgColumn, caseId: AnyPgColumn) =>
  foreignKey({
    columns: [organizationId, caseId],
    foreignColumns: [applicationCases.organizationId, applicationCases.id],
  }).onDelete("cascade");

const reviewContactForeignKey = (organizationId: AnyPgColumn, contactId: AnyPgColumn) =>
  foreignKey({
    columns: [organizationId, contactId],
    foreignColumns: [contacts.organizationId, contacts.id],
  });

const reviewCriteriaForeignKey = (roundId: AnyPgColumn, version: AnyPgColumn) =>
  foreignKey({
    columns: [roundId, version],
    foreignColumns: [criteriaVersions.roundPublicId, criteriaVersions.version],
  });

export const reviewRequests = pgTable(
  "review_requests",
  {
    organizationId: text("organization_id").notNull(),
    caseId: text("case_id").notNull(),
    id: uuid().notNull(),
    contactId: uuid("contact_id").notNull(),
    reviewer: text().notNull(),
    applicationVersion: integer("material_version").notNull(),
    criteriaRoundPublicId: text("criteria_round_id").notNull(),
    criteriaVersion: integer("criteria_version").notNull(),
    status: text({ enum: ["outstanding", "received", "cancelled"] }).notNull(),
    recorderUserId: text("recorder_user_id"),
    recorderName: text("recorder_name"),
    recorderRecordedAt: timestamp("recorder_recorded_at", { withTimezone: true }),
    recorderProvenanceInterface: text("recorder_provenance_interface"),
    recorderProvenanceClientId: text("recorder_provenance_client_id"),
    closedByUserId: text("closed_by_user_id"),
    closedByName: text("closed_by_name"),
    closedByRecordedAt: timestamp("closed_by_recorded_at", { withTimezone: true }),
    closedByProvenanceInterface: text("closed_by_provenance_interface"),
    closedByProvenanceClientId: text("closed_by_provenance_client_id"),
    closedCause: text("closed_cause"),
    position: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.id] }),
    foreignKey({
      name: "review_requests_case_fk",
      columns: [t.organizationId, t.criteriaRoundPublicId, t.caseId],
      foreignColumns: [
        applicationCases.organizationId,
        applicationCases.roundId,
        applicationCases.id,
      ],
    }).onDelete("cascade"),
    reviewContactForeignKey(t.organizationId, t.contactId),
    applicationMaterialForeignKey(t.caseId, t.applicationVersion),
    reviewCriteriaForeignKey(t.criteriaRoundPublicId, t.criteriaVersion),
    index("review_requests_round_idx").on(t.organizationId, t.criteriaRoundPublicId, t.caseId),
    index("review_requests_case_idx").on(t.organizationId, t.caseId),
    index("review_requests_contact_idx").on(t.organizationId, t.contactId),
    index("review_requests_material_idx").on(t.caseId, t.applicationVersion),
    index("review_requests_criteria_idx").on(t.criteriaRoundPublicId, t.criteriaVersion),
    uniqueIndex("review_requests_outstanding_key")
      .on(t.caseId, t.contactId)
      .where(sql`${t.status} = 'outstanding'`),
    enumCheck("review_requests_status_check", t.status, ["outstanding", "received", "cancelled"]),
    nonNegativeCheck("review_requests_position_check", t.position),
    check(
      "review_requests_recorder_check",
      sql`((${t.recorderUserId} is null) = (${t.recorderName} is null)) and ((${t.recorderUserId} is null) = (${t.recorderRecordedAt} is null))`,
    ),
    provenanceCheck(
      "review_requests_recorder_provenance_check",
      t.recorderProvenanceInterface,
      t.recorderProvenanceClientId,
      { user: t.recorderUserId },
    ),
    check(
      "review_requests_closed_by_check",
      sql`((${t.closedByUserId} is null) = (${t.closedByName} is null)) and ((${t.closedByUserId} is null) = (${t.closedByRecordedAt} is null))`,
    ),
    provenanceCheck(
      "review_requests_closed_by_provenance_check",
      t.closedByProvenanceInterface,
      t.closedByProvenanceClientId,
      { user: t.closedByUserId },
    ),
    check(
      "review_requests_closed_cause_check",
      sql`${t.closedCause} is null or (${t.closedByUserId} is not null and ${t.closedCause} in (${sqlStringList(reviewClosureCauses)}))`,
    ),
    check(
      "review_requests_closure_status_check",
      sql`(${t.status} <> 'outstanding' OR ${t.closedByUserId} IS NULL)
        AND (${t.status} <> 'cancelled' OR ${t.closedByUserId} IS NOT NULL)
        AND (${t.status} = 'cancelled' OR ${t.closedCause} IS NULL)`,
    ),
  ],
).enableRLS();

export const assessments = pgTable(
  "assessments",
  {
    organizationId: text("organization_id").notNull(),
    caseId: text("case_id").notNull(),
    id: uuid().notNull(),
    contactId: uuid("contact_id").notNull(),
    reviewer: text().notNull(),
    requestId: uuid("request_id"),
    previousId: uuid("previous_id"),
    authorUserId: text("author_user_id").references(() => appUsers.id),
    position: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.id] }),
    reviewCaseForeignKey(t.organizationId, t.caseId),
    reviewContactForeignKey(t.organizationId, t.contactId),
    unique("assessments_request_key").on(t.caseId, t.requestId),
    foreignKey({
      columns: [t.caseId, t.requestId],
      foreignColumns: [reviewRequests.caseId, reviewRequests.id],
    }),
    index("assessments_case_idx").on(t.organizationId, t.caseId),
    index("assessments_contact_idx").on(t.organizationId, t.contactId),
    index("assessments_author_user_idx").on(t.authorUserId),
    index("assessments_previous_idx").on(t.caseId, t.previousId),
    uniqueIndex("assessments_previous_key")
      .on(t.caseId, t.previousId)
      .where(sql`${t.previousId} IS NOT NULL`),
    check("assessments_previous_check", sql`${t.previousId} IS NULL OR ${t.previousId} <> ${t.id}`),
    nonNegativeCheck("assessments_position_check", t.position),
  ],
).enableRLS();

export const assessmentVersions = pgTable(
  "assessment_versions",
  {
    organizationId: text("organization_id").notNull(),
    caseId: text("case_id").notNull(),
    assessmentId: uuid("assessment_id").notNull(),
    version: integer().notNull(),
    applicationVersion: integer("material_version"),
    criteriaRoundPublicId: text("criteria_round_id"),
    criteriaVersion: integer("criteria_version"),
    assessedOn: date("assessed_on"),
    position: text(),
    amountMinorUnits: moneyMinorUnits("amount_minor_units"),
    amountCurrency: text("amount_currency").$type<"EUR">(),
    reasoning: text().notNull(),
    recorderUserId: text("recorder_user_id"),
    recorderName: text("recorder_name"),
    recorderRecordedAt: timestamp("recorder_recorded_at", { withTimezone: true }),
    recorderProvenanceInterface: text("recorder_provenance_interface"),
    recorderProvenanceClientId: text("recorder_provenance_client_id"),
    note: text().notNull(),
    recordedAt: recordedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.assessmentId, t.version] }),
    // Versions without criteria still belong to a case in the same workspace.
    reviewCaseForeignKey(t.organizationId, t.caseId),
    foreignKey({
      name: "assessment_versions_case_round_fk",
      columns: [t.organizationId, t.criteriaRoundPublicId, t.caseId],
      foreignColumns: [
        applicationCases.organizationId,
        applicationCases.roundId,
        applicationCases.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.caseId, t.assessmentId],
      foreignColumns: [assessments.caseId, assessments.id],
    }).onDelete("cascade"),
    applicationMaterialForeignKey(t.caseId, t.applicationVersion),
    reviewCriteriaForeignKey(t.criteriaRoundPublicId, t.criteriaVersion),
    index("assessment_versions_case_idx").on(t.organizationId, t.caseId),
    index("assessment_versions_round_idx").on(t.organizationId, t.criteriaRoundPublicId, t.caseId),
    index("assessment_versions_material_idx").on(t.caseId, t.applicationVersion),
    index("assessment_versions_criteria_idx").on(t.criteriaRoundPublicId, t.criteriaVersion),
    positiveCheck("assessment_versions_version_check", t.version),
    check(
      "assessment_versions_criteria_pair_check",
      sql`(${t.criteriaRoundPublicId} is null) = (${t.criteriaVersion} is null)`,
    ),
    check(
      "assessment_versions_position_check",
      sql`${t.position} is null or ${t.position} in (${sqlStringList(assessmentPositions)})`,
    ),
    check(
      "assessment_versions_amount_check",
      sql`(${t.amountMinorUnits} is null) = (${t.amountCurrency} is null) and (${t.amountMinorUnits} is null or (${t.amountMinorUnits} >= 0 and ${t.amountMinorUnits} <> 'NaN' and ${t.amountCurrency} = 'EUR'))`,
    ),
    check(
      "assessment_versions_position_amount_check",
      sql`${t.position} is null or ${t.amountMinorUnits} is null or (${t.position} in (${sqlStringList(zeroAmountAssessmentPositions)})) = (${t.amountMinorUnits} = 0)`,
    ),
    check(
      "assessment_versions_reasoning_check",
      sql`length(btrim(${t.reasoning})) > 0 and length(${t.reasoning}) <= 20000`,
    ),
    check("assessment_versions_note_check", sql`length(${t.note}) <= 2000`),
    check(
      "assessment_versions_recorder_check",
      sql`((${t.recorderUserId} is null) = (${t.recorderName} is null)) and ((${t.recorderUserId} is null) = (${t.recorderRecordedAt} is null))`,
    ),
    provenanceCheck(
      "assessment_versions_recorder_provenance_check",
      t.recorderProvenanceInterface,
      t.recorderProvenanceClientId,
      { user: t.recorderUserId },
    ),
  ],
).enableRLS();

export const assessmentVersionObservations = pgTable(
  "assessment_version_observations",
  {
    caseId: text("case_id").notNull(),
    assessmentId: uuid("assessment_id").notNull(),
    version: integer().notNull(),
    position: integer().notNull(),
    criterionId: uuid("criterion_id"),
    criterion: text().notNull(),
    text: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.assessmentId, t.version, t.position] }),
    foreignKey({
      columns: [t.caseId, t.assessmentId, t.version],
      foreignColumns: [
        assessmentVersions.caseId,
        assessmentVersions.assessmentId,
        assessmentVersions.version,
      ],
    }).onDelete("cascade"),
    positiveCheck("assessment_version_observations_version_check", t.version),
    nonNegativeCheck("assessment_version_observations_position_check", t.position),
    check("assessment_version_observations_criterion_check", sql`length(${t.criterion}) <= 200`),
    check("assessment_version_observations_text_check", sql`length(${t.text}) <= 5000`),
  ],
).enableRLS();

export const reviewStates = pgTable(
  "review_states",
  {
    caseId: text("case_id")
      .primaryKey()
      .references(() => applicationCases.id, { onDelete: "cascade" }),
    revision: optimisticRevision(),
  },
  (t) => [nonNegativeCheck("review_states_revision_check", t.revision)],
).enableRLS();
