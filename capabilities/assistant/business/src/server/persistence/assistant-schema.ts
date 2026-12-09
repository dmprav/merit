import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { appUsers } from "@merit/auth/schema";
import {
  enumCheck,
  nonBlankCheck,
  nonNegativeCheck,
  optimisticRevision,
  publicId,
  recordedAt,
  sqlStringList,
} from "@merit/db/schema";
import { organizations } from "@merit/organizations/schema";

import { assistantStatuses, assistantStopStatuses } from "../../domain/checkpoint";
import {
  actionStatuses,
  type Action,
  type ConversationState,
  type Message,
} from "../../domain/state";
import { workspaceDependencyKinds } from "../../domain/tools";

export const assistantConversations = pgTable(
  "assistant_conversations",
  {
    id: publicId(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => appUsers.id),
    // Historical membership identity survives removal so rejoining cannot expose this chat.
    membershipId: uuid("membership_id").notNull(),
    revision: optimisticRevision(),
    status: text({ enum: assistantStatuses }).notNull(),
    state: jsonb()
      .$type<
        Omit<
          ConversationState,
          "groups" | "dependencies" | "modelAttempt" | "messages" | "sources" | "historyWindow"
        > & {
          version: 1;
          messageCount: number;
          turns: number;
          turnStart: number;
          groupIds: string[];
        }
      >()
      .notNull(),
    stoppedByConsent: boolean("stopped_by_consent").notNull().default(false),
    modelAttemptId: text("model_attempt_id"),
    modelAttemptUntil: bigint("model_attempt_until", { mode: "number" }),
    modelAttemptSent: integer("model_attempt_sent"),
    createdAt: recordedAt("created_at"),
    updatedAt: recordedAt("updated_at"),
  },
  (table) => [
    nonNegativeCheck("assistant_conversations_revision_check", table.revision),
    nonNegativeCheck("assistant_conversations_model_sent_check", table.modelAttemptSent),
    enumCheck("assistant_conversations_status_check", table.status, assistantStatuses),
    check("assistant_conversations_state_check", sql`jsonb_typeof(${table.state}) = 'object'`),
    check(
      "assistant_conversations_claim_check",
      sql`(${table.modelAttemptId} IS NULL) = (${table.modelAttemptUntil} IS NULL) AND (${table.modelAttemptId} IS NOT NULL OR ${table.modelAttemptSent} IS NULL)`,
    ),
    check(
      "assistant_conversations_stop_check",
      sql`NOT ${table.stoppedByConsent} OR ${table.status} IN (${sqlStringList(assistantStopStatuses, sql`,`)})`,
    ),
    index("assistant_conversations_owner_idx").on(
      table.organizationId,
      table.userId,
      table.membershipId,
      table.updatedAt,
      table.id,
    ),
    index("assistant_conversations_user_idx").on(table.userId),
    index("assistant_conversations_running_idx")
      .on(table.id)
      .where(sql`${table.status} = 'running'`),
    index("assistant_conversations_user_running_idx")
      .on(table.userId)
      .where(sql`${table.status} = 'running'`),
  ],
).enableRLS();

const conversationId = () =>
  text("conversation_id")
    .notNull()
    .references(() => assistantConversations.id, { onDelete: "cascade" });

export const assistantMessages = pgTable(
  "assistant_messages",
  {
    conversationId: conversationId(),
    position: integer().notNull(),
    message: jsonb().$type<Message>().notNull(),
    observation: jsonb().$type<Pick<Extract<Message, { role: "tool" }>, "input" | "result">>(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.position] }),
    nonNegativeCheck("assistant_messages_position_check", table.position),
    index("assistant_messages_users_idx")
      .on(table.conversationId, table.position)
      .where(sql`${table.message}->>'role' = 'user'`),
    index("assistant_messages_outcomes_idx")
      .on(table.conversationId, table.position)
      .where(
        sql`${table.message}->'result'->>'phase' = 'execution' OR ${table.message}->'result' ? 'delivery'`,
      ),
  ],
).enableRLS();

/** Inverted index of tool receipts that cite each saved source. */
export const assistantMessageCitations = pgTable(
  "assistant_message_citations",
  {
    conversationId: text("conversation_id").notNull(),
    key: text().notNull(),
    position: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.key, table.position] }),
    foreignKey({
      name: "assistant_message_citations_message_fk",
      columns: [table.conversationId, table.position],
      foreignColumns: [assistantMessages.conversationId, assistantMessages.position],
    }).onDelete("cascade"),
    foreignKey({
      name: "assistant_message_citations_source_fk",
      columns: [table.conversationId, table.key],
      foreignColumns: [assistantSources.conversationId, assistantSources.key],
    }).onDelete("cascade"),
    index("assistant_message_citations_message_idx").on(table.conversationId, table.position),
  ],
).enableRLS();

export const assistantSources = pgTable(
  "assistant_sources",
  {
    conversationId: conversationId(),
    position: integer().notNull(),
    source: jsonb().$type<ConversationState["sources"][number]>().notNull(),
    key: text("citation_key")
      .notNull()
      .generatedAlwaysAs(sql`source->>'key'`),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.position] }),
    unique("assistant_sources_key_idx").on(table.conversationId, table.key),
    nonBlankCheck("assistant_sources_citation_key_check", table.key),
    nonNegativeCheck("assistant_sources_position_check", table.position),
  ],
).enableRLS();

const dependencyKinds = [...workspaceDependencyKinds, "assignment"] as const;

export const assistantDependencies = pgTable(
  "assistant_dependencies",
  {
    conversationId: conversationId(),
    position: integer().notNull(),
    kind: text({ enum: dependencyKinds }).notNull(),
    // Historical access must survive deletion or reinstatement of the assignment.
    assignmentId: uuid("assignment_id"),
    evidence: boolean(),
    active: boolean(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.position] }),
    nonNegativeCheck("assistant_dependencies_position_check", table.position),
    enumCheck("assistant_dependencies_kind_check", table.kind, dependencyKinds),
    check(
      "assistant_dependencies_assignment_check",
      sql`(${table.kind} = 'assignment') = (${table.assignmentId} IS NOT NULL) AND (${table.kind} = 'assignment') = (${table.evidence} IS NOT NULL) AND (${table.active} IS NULL OR (${table.kind} = 'assignment' AND ${table.active}))`,
    ),
    index("assistant_dependencies_assignment_idx")
      .on(table.assignmentId, table.conversationId)
      .where(sql`${table.assignmentId} IS NOT NULL`),
  ],
).enableRLS();

export const assistantActions = pgTable(
  "assistant_actions",
  {
    conversationId: conversationId(),
    groupPosition: integer("group_position").notNull(),
    position: integer().notNull(),
    actionId: text("action_id").notNull(),
    status: text({ enum: actionStatuses }).notNull(),
    details: jsonb()
      .$type<Omit<Action, "id" | "status" | "delivery" | "deliveryAttempt">>()
      .notNull(),
    delivery: jsonb().$type<NonNullable<Action["delivery"]>>(),
    deliveryAttempt: jsonb("delivery_attempt").$type<NonNullable<Action["deliveryAttempt"]>>(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.groupPosition, table.position] }),
    unique("assistant_actions_action_key").on(table.conversationId, table.actionId),
    nonBlankCheck("assistant_actions_action_id_check", table.actionId),
    nonNegativeCheck("assistant_actions_group_position_check", table.groupPosition),
    nonNegativeCheck("assistant_actions_position_check", table.position),
    enumCheck("assistant_actions_status_check", table.status, actionStatuses),
    index("assistant_actions_recovery_idx").on(table.conversationId)
      .where(sql`${table.status} = 'reviewing' OR (${table.delivery} IS NOT NULL AND
        (${table.status} = 'delivering' OR (${table.status} = 'stopped' AND ${table.deliveryAttempt} IS NOT NULL)))`),
  ],
).enableRLS();
