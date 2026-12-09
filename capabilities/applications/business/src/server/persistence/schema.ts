import { sql } from "drizzle-orm";
import {
  check,
  jsonb,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

import { appUsers } from "@merit/auth/schema";
import { contacts } from "@merit/contacts/schema";
import {
  enumCheck,
  moneyMinorUnits,
  nonNegativeCheck,
  nonNegativeMoney,
  optimisticRevision,
  positiveCheck,
  publicId,
  uuidPk,
  recordedAt,
} from "@merit/db/schema";
import { organizations } from "@merit/organizations/schema";
import { fundingRounds } from "@merit/rounds/schema";

import { pdfSampleNames, type ApplicationPdf } from "../../domain/pdf";

export const applicationCases = pgTable(
  "application_cases",
  {
    id: publicId(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    roundId: text("round_id").notNull(),
    position: integer().notNull().default(0),
    materialVersion: integer("material_version").notNull(),
    revision: optimisticRevision(),
    contactId: uuid("contact_id"),
    intakeStatus: text("intake_status", { enum: ["in_preparation", "ready"] }).notNull(),
    withdrawnOn: date("withdrawn_on"),
    withdrawalReason: text("withdrawal_reason"),
    withdrawalRecorderUserId: text("withdrawal_recorder_user_id"),
    withdrawalRecorderName: text("withdrawal_recorder_name"),
    withdrawalRecordedAt: timestamp("withdrawal_recorded_at", { withTimezone: true }),
    // The current recorded title and applicant, kept beside `material_version` for workspace search.
    searchTitle: text("search_title").notNull().default(""),
    searchApplicant: text("search_applicant").notNull().default(""),
    summary: text().notNull().default(""),
    summaryAuthorUserId: text("summary_author_user_id"),
    summaryAuthorName: text("summary_author_name"),
    summaryRecordedAt: timestamp("summary_recorded_at", { withTimezone: true }),
    attention: text().array().notNull().default([]),
  },
  (t) => [
    foreignKey({
      columns: [t.organizationId, t.roundId],
      foreignColumns: [fundingRounds.organizationId, fundingRounds.id],
    }),
    unique("application_cases_owner_key").on(t.organizationId, t.id),
    unique("application_cases_round_key").on(t.organizationId, t.roundId, t.id),
    foreignKey({
      columns: [t.organizationId, t.contactId],
      foreignColumns: [contacts.organizationId, contacts.id],
    }),
    index("application_cases_contact_idx").on(t.organizationId, t.contactId),
    index("application_cases_current_material_idx").on(t.id, t.materialVersion),
    unique("application_cases_round_position_key").on(t.organizationId, t.roundId, t.position),
    nonNegativeCheck("application_cases_position_check", t.position),
    positiveCheck("application_cases_material_version_check", t.materialVersion),
    nonNegativeCheck("application_cases_revisions_check", t.revision),
    enumCheck("application_cases_status_check", t.intakeStatus, ["in_preparation", "ready"]),
    check(
      "application_cases_withdrawal_check",
      sql`(${t.withdrawnOn} IS NULL AND ${t.withdrawalReason} IS NULL AND ${t.withdrawalRecorderUserId} IS NULL AND ${t.withdrawalRecorderName} IS NULL AND ${t.withdrawalRecordedAt} IS NULL) OR (${t.withdrawnOn} IS NOT NULL AND ${t.withdrawalReason} IS NOT NULL AND ${t.withdrawalRecorderUserId} IS NOT NULL AND ${t.withdrawalRecorderName} IS NOT NULL AND ${t.withdrawalRecordedAt} IS NOT NULL)`,
    ),
    check(
      "application_cases_summary_author_check",
      sql`(${t.summaryAuthorUserId} IS NULL AND ${t.summaryAuthorName} IS NULL AND ${t.summaryRecordedAt} IS NULL) OR (${t.summaryAuthorUserId} IS NOT NULL AND ${t.summaryAuthorName} IS NOT NULL AND ${t.summaryRecordedAt} IS NOT NULL)`,
    ),
  ],
).enableRLS();
export const materialVersions = pgTable(
  "material_versions",
  {
    caseId: text("case_id")
      .notNull()
      .references(() => applicationCases.id, { onDelete: "cascade" }),
    version: integer().notNull(),
    title: text().notNull(),
    requestedMinorUnits: moneyMinorUnits("requested_minor_units"),
    requestedCurrency: text("requested_currency").$type<"EUR">(),
    submissionVersion: integer("submission_version"),
    applicantOrganization: text("applicant_organization"),
    submittedOn: date("submitted_on"),
    projectPeriod: text("project_period"),
    pdfs: jsonb().$type<ApplicationPdf[]>().notNull().default([]),
    changeKind: text("change_kind").notNull(),
    sourceKind: text("source_kind", { enum: ["recorded_external", "fictional_example"] })
      .notNull()
      .default("recorded_external"),
    reason: text(),
    recordedByUserId: text("recorded_by_user_id").references(() => appUsers.id),
    recordedAt: recordedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.version] }),
    check(
      "material_versions_pdfs_check",
      sql`jsonb_typeof(${t.pdfs}) = 'array' AND jsonb_array_length(${t.pdfs}) <= 5`,
    ),
    index("material_versions_recorded_by_idx").on(t.recordedByUserId),
    positiveCheck("material_version_positive", t.version),
    check(
      "material_requested_check",
      sql`(${t.requestedMinorUnits} IS NULL) = (${t.requestedCurrency} IS NULL) AND (${t.requestedMinorUnits} IS NULL OR (${nonNegativeMoney(t.requestedMinorUnits)} AND ${t.requestedCurrency} = 'EUR'))`,
    ),
    check(
      "material_submission_check",
      sql`(${t.submissionVersion} IS NULL AND ${t.applicantOrganization} IS NULL AND ${t.submittedOn} IS NULL AND ${t.projectPeriod} IS NULL) OR (${t.submissionVersion} IS NOT NULL AND ${t.submissionVersion} > 0)`,
    ),
    enumCheck("material_versions_change_kind_check", t.changeKind, [
      "initial",
      "recorded",
      "save_content",
      "correction",
      "revision",
    ]),
    enumCheck("material_source_kind_check", t.sourceKind, [
      "recorded_external",
      "fictional_example",
    ]),
  ],
).enableRLS();

/** Keep a reference to the exact material version a record was based on. */
export const applicationMaterialForeignKey = (caseId: AnyPgColumn, version: AnyPgColumn) =>
  foreignKey({
    columns: [caseId, version],
    foreignColumns: [materialVersions.caseId, materialVersions.version],
  });

export const materialVersionAnswers = pgTable(
  "material_version_answers",
  {
    caseId: text("case_id").notNull(),
    materialVersion: integer("material_version").notNull(),
    position: integer().notNull(),
    questionId: uuid("question_id").notNull(),
    question: text().notNull(),
    response: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.materialVersion, t.position] }),
    foreignKey({
      columns: [t.caseId, t.materialVersion],
      foreignColumns: [materialVersions.caseId, materialVersions.version],
    }).onDelete("cascade"),
    unique("material_version_answers_question_key").on(t.caseId, t.materialVersion, t.questionId),
    nonNegativeCheck("material_version_answers_position_check", t.position),
  ],
).enableRLS();
export const materialVersionEvidence = pgTable(
  "material_version_evidence",
  {
    caseId: text("case_id").notNull(),
    materialVersion: integer("material_version").notNull(),
    position: integer().notNull(),
    evidenceVersion: integer("evidence_version").notNull(),
    passage: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.materialVersion, t.position] }),
    foreignKey({
      columns: [t.caseId, t.materialVersion],
      foreignColumns: [materialVersions.caseId, materialVersions.version],
    }).onDelete("cascade"),
    nonNegativeCheck("material_version_evidence_position_check", t.position),
    positiveCheck("material_version_evidence_version_check", t.evidenceVersion),
  ],
).enableRLS();
export const materialDrafts = pgTable(
  "material_drafts",
  {
    caseId: text("case_id")
      .primaryKey()
      .references(() => applicationCases.id, { onDelete: "cascade" }),
    baseMaterialVersion: integer("base_material_version").notNull(),
    kind: text({ enum: ["correction", "revision"] }).notNull(),
    title: text().notNull(),
    applicant: text().notNull(),
    projectPeriod: text("project_period"),
    pdfs: jsonb().$type<ApplicationPdf[]>().notNull().default([]),
    requested: text().notNull(),
    reason: text().notNull(),
    revision: integer().notNull(),
    updatedAt: recordedAt("updated_at"),
  },
  (t) => [
    foreignKey({
      columns: [t.caseId, t.baseMaterialVersion],
      foreignColumns: [materialVersions.caseId, materialVersions.version],
    }),
    check(
      "material_drafts_pdfs_check",
      sql`jsonb_typeof(${t.pdfs}) = 'array' AND jsonb_array_length(${t.pdfs}) <= 5`,
    ),
    index("material_drafts_base_material_idx").on(t.caseId, t.baseMaterialVersion),
    positiveCheck("material_drafts_base_material_version_check", t.baseMaterialVersion),
    enumCheck("material_drafts_kind_check", t.kind, ["correction", "revision"]),
    nonNegativeCheck("material_drafts_revision_check", t.revision),
  ],
).enableRLS();
export const materialDraftAnswers = pgTable(
  "material_draft_answers",
  {
    caseId: text("case_id")
      .notNull()
      .references(() => materialDrafts.caseId, { onDelete: "cascade" }),
    position: integer().notNull(),
    questionId: uuid("question_id").notNull(),
    question: text().notNull(),
    response: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.position] }),
    unique("material_draft_answers_question_key").on(t.caseId, t.questionId),
    nonNegativeCheck("material_draft_answers_position_check", t.position),
  ],
).enableRLS();

// Receipts survive deletion so a lost creation response cannot create a second case.
export const applicationCreationReceipts = pgTable(
  "application_creation_receipts",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    requestId: uuid("request_id").notNull(),
    publicId: text("case_id").notNull(),
    recordedAt: recordedAt(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.requestId] })],
).enableRLS();

const applicationFileKey = (column: AnyPgColumn) =>
  sql`${column} ~ '^files/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'`;

// File identity and bytes stay immutable. A creation-stage file acquires its case when
// intake commits; snapshots retain only the filename, size, and stable document ID.
// A demo sample names one bundled file and has no object. A missing object key is NULL,
// and the unique constraint allows more than one NULL.
export const applicationPdfs = pgTable(
  "application_pdfs",
  {
    id: uuidPk(),
    organizationId: text("organization_id").notNull(),
    roundId: text("round_id").notNull(),
    // A replacement upload is scoped to its case before it is attached.
    caseId: text("case_id"),
    uploaderId: text("uploader_id")
      .notNull()
      .references(() => appUsers.id),
    filename: text().notNull(),
    objectKey: text("object_key").unique(),
    byteLength: integer("byte_length").notNull(),
    sha256: text(),
    sample: text("sample"),
    createdAt: recordedAt("created_at"),
    attachedAt: timestamp("attached_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      columns: [t.organizationId, t.roundId],
      foreignColumns: [fundingRounds.organizationId, fundingRounds.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "application_pdfs_case_fk",
      columns: [t.organizationId, t.roundId, t.caseId],
      foreignColumns: [
        applicationCases.organizationId,
        applicationCases.roundId,
        applicationCases.id,
      ],
    }).onDelete("cascade"),
    index("application_pdfs_round_idx").on(t.organizationId, t.roundId, t.caseId),
    index("application_pdfs_case_idx").on(t.organizationId, t.caseId),
    index("application_pdfs_uploader_idx").on(t.uploaderId),
    index("application_pdfs_staged_idx")
      .on(t.organizationId, t.createdAt)
      .where(sql`${t.attachedAt} IS NULL`),
    check("application_pdfs_filename_check", sql`length(btrim(${t.filename})) BETWEEN 1 AND 255`),
    check("application_pdfs_size_check", sql`${t.byteLength} BETWEEN 1 AND 25000000`),
    check("application_pdfs_digest_check", sql`${t.sha256} ~ '^[a-f0-9]{64}$'`),
    check("application_pdfs_object_key_check", applicationFileKey(t.objectKey)),
    check(
      "application_pdfs_attachment_check",
      sql`${t.attachedAt} IS NULL OR (${t.caseId} IS NOT NULL AND ${t.attachedAt} >= ${t.createdAt})`,
    ),
    enumCheck("application_pdfs_sample_check", t.sample, pdfSampleNames),
    check(
      "application_pdfs_bytes_check",
      sql`((${t.sample} IS NOT NULL AND ${t.objectKey} IS NULL AND ${t.sha256} IS NULL) OR (${t.sample} IS NULL AND ${t.objectKey} IS NOT NULL AND ${t.sha256} IS NOT NULL)) IS TRUE`,
    ),
  ],
).enableRLS();

// Keys removed from application_pdfs, including cascade from a round, case, or demo.
// The operator cleanup command deletes the objects and then these rows.
export const pendingFileDeletions = pgTable(
  "pending_file_deletions",
  {
    objectKey: text("object_key").primaryKey(),
    enqueuedAt: recordedAt("enqueued_at"),
  },
  (t) => [
    index("pending_file_deletions_queue_idx").on(t.enqueuedAt, t.objectKey),
    check("pending_file_deletions_key_check", applicationFileKey(t.objectKey)),
  ],
);
