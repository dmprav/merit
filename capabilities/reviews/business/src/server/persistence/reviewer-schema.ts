import { sql } from "drizzle-orm";
import {
  pgTable,
  primaryKey,
  uuid,
  text,
  integer,
  date,
  timestamp,
  foreignKey,
  unique,
  check,
  index,
} from "drizzle-orm/pg-core";

import { applicationCases } from "@merit/applications/schema";
import { appUsers } from "@merit/auth/schema";
import {
  enumCheck,
  nonNegativeCheck,
  normalizedEmailCheck,
  optimisticRevision,
  recordedAt,
  sqlStringList,
} from "@merit/db/schema";

import { assessmentPositions } from "../../domain/review-state";
import {
  reviewerManagementActions,
  reviewerResponseActions,
  reviewerStatuses,
  reviewerStatusesRequiringIdentity,
  type ReviewerStatus,
} from "../../domain/reviewer";
import { reviewRequests, assessments } from "./schema";

export const reviewAssignments = pgTable(
  "review_assignments",
  {
    id: uuid().primaryKey(),
    organizationId: text("organization_id").notNull(),
    caseId: text("case_id").notNull(),
    requestId: uuid("request_id").notNull(),
    email: text().notNull(),
    reviewerUserId: text("reviewer_user_id").references(() => appUsers.id),
    membershipId: uuid("membership_id").notNull(),
    accessRevokedAt: timestamp("access_revoked_at", { withTimezone: true }),
    managerUserId: text("manager_user_id")
      .notNull()
      .references(() => appUsers.id),
    managerName: text("manager_name").notNull(),
    managerEmail: text("manager_email").notNull(),
    dueDate: date("due_date"),
    status: text().$type<ReviewerStatus>().notNull().default("invited"),
    revision: optimisticRevision(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    assessmentId: uuid("assessment_id"),
    conflict: text().notNull().default(""),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("review_assignments_request_key").on(t.caseId, t.requestId),
    normalizedEmailCheck("review_assignments_email_check", t.email),
    foreignKey({
      columns: [t.organizationId, t.caseId],
      foreignColumns: [applicationCases.organizationId, applicationCases.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.caseId, t.requestId],
      foreignColumns: [reviewRequests.caseId, reviewRequests.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.caseId, t.assessmentId],
      foreignColumns: [assessments.caseId, assessments.id],
    }),
    enumCheck("review_assignment_status", t.status, reviewerStatuses),
    nonNegativeCheck("review_assignment_revision", t.revision),
    check(
      "review_assignment_identity",
      sql`${t.status} NOT IN (${sqlStringList(reviewerStatusesRequiringIdentity)}) OR (${t.reviewerUserId} IS NOT NULL AND ${t.acceptedAt} IS NOT NULL)`,
    ),
    check(
      "review_assignment_submission",
      sql`${t.status} <> 'submitted' OR ${t.assessmentId} IS NOT NULL`,
    ),
    index("review_assignments_case_idx").on(t.organizationId, t.caseId),
    index("review_assignments_membership_idx").on(t.organizationId, t.membershipId),
    index("review_assignments_manager_idx").on(t.managerUserId),
    index("review_assignments_assessment_idx").on(t.caseId, t.assessmentId),
    index("review_assignments_reviewer").on(t.reviewerUserId),
    index("review_assignments_email").on(t.email),
  ],
).enableRLS();

export const reviewerDrafts = pgTable(
  "reviewer_drafts",
  {
    assignmentId: uuid("assignment_id")
      .primaryKey()
      .references(() => reviewAssignments.id, { onDelete: "cascade" }),
    revision: optimisticRevision(),
    position: text(),
    amount: text(),
    reasoning: text().notNull().default(""),
    note: text().notNull().default(""),
    lastCommandId: uuid("last_command_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    nonNegativeCheck("reviewer_draft_revision", t.revision),
    check(
      "reviewer_draft_position_check",
      sql`${t.position} is null or ${t.position} in (${sqlStringList(assessmentPositions)})`,
    ),
    check("reviewer_draft_amount_check", sql`${t.amount} is null or length(${t.amount}) <= 32`),
    check("reviewer_draft_reasoning_check", sql`length(${t.reasoning}) <= 20000`),
    check("reviewer_draft_note_check", sql`length(${t.note}) <= 2000`),
  ],
).enableRLS();

export const reviewerDraftObservations = pgTable(
  "reviewer_draft_observations",
  {
    assignmentId: uuid("assignment_id")
      .notNull()
      .references(() => reviewerDrafts.assignmentId, { onDelete: "cascade" }),
    position: integer().notNull(),
    criterionId: uuid("criterion_id"),
    criterion: text().notNull(),
    text: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.assignmentId, t.position] }),
    nonNegativeCheck("reviewer_draft_observations_position_check", t.position),
    check("reviewer_draft_observations_criterion_check", sql`length(${t.criterion}) <= 200`),
    check("reviewer_draft_observations_text_check", sql`length(${t.text}) <= 5000`),
  ],
).enableRLS();

const reviewerReceiptActions = [
  "invite",
  ...reviewerManagementActions,
  ...reviewerResponseActions,
  "submit",
] as const;

export const reviewerCommandReceipts = pgTable(
  "reviewer_command_receipts",
  {
    assignmentId: uuid("assignment_id")
      .notNull()
      .references(() => reviewAssignments.id, { onDelete: "cascade" }),
    commandId: uuid("command_id").notNull(),
    action: text({ enum: reviewerReceiptActions }).notNull(),
    resultRevision: integer("result_revision").notNull(),
    recordedAt: recordedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.assignmentId, t.commandId] }),
    enumCheck("reviewer_command_receipts_action_check", t.action, reviewerReceiptActions),
    nonNegativeCheck("reviewer_command_receipts_revision_check", t.resultRevision),
  ],
).enableRLS();

export const reviewerMessages = pgTable(
  "reviewer_messages",
  {
    id: uuid().primaryKey(),
    deliveryToken: uuid("delivery_token").defaultRandom().notNull(),
    assignmentId: uuid("assignment_id")
      .notNull()
      .references(() => reviewAssignments.id, { onDelete: "cascade" }),
    deliveryManagerUserId: text("delivery_manager_user_id").references(() => appUsers.id),
    kind: text({ enum: ["invitation", "submission"] }).notNull(),
    recipient: text().notNull(),
    status: text({ enum: ["pending", "sent", "failed"] })
      .notNull()
      .default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("reviewer_messages_assignment").on(t.assignmentId, t.kind, t.createdAt, t.id),
    index("reviewer_messages_kind_time_idx").on(t.kind, t.createdAt),
    index("reviewer_messages_delivery_manager").on(t.deliveryManagerUserId, t.assignmentId),
    index("reviewer_messages_pending")
      .on(t.id)
      .where(sql`${t.status} = 'pending'`),
    enumCheck("reviewer_messages_kind_check", t.kind, ["invitation", "submission"]),
    enumCheck("reviewer_messages_status_check", t.status, ["pending", "sent", "failed"]),
  ],
).enableRLS();
