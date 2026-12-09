import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { enumCheck, nonNegativeCheck, recordedAt } from "@merit/db/schema";

import {
  aiProviderIds,
  providerAttemptFeatures,
  providerAttemptOutcomes,
} from "../../domain/provider-attempt";
import { organizations } from "./membership-schema";

export const aiProviderAttempts = pgTable(
  "ai_provider_attempts",
  {
    attemptId: uuid("attempt_id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    feature: text({ enum: providerAttemptFeatures }).notNull(),
    // Historical addresses survive chat, application and actor deletion for workspace accounting.
    conversationId: text("conversation_id"),
    turnNumber: integer("turn_number"),
    runId: uuid("run_id"),
    provider: text({ enum: aiProviderIds }).notNull().default("openai"),
    requestedModel: text("requested_model").notNull(),
    startedAt: recordedAt("started_at"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    outcome: text({ enum: providerAttemptOutcomes }),
    elapsedMs: integer("elapsed_ms"),
    httpStatus: integer("http_status"),
    requestId: text("request_id"),
    retryAfterMs: integer("retry_after_ms"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cachedInputTokens: integer("cached_input_tokens"),
    returnedModel: text("returned_model"),
  },
  (t) => [
    index("ai_provider_attempts_workspace_time_idx").on(t.organizationId, t.startedAt),
    enumCheck("ai_provider_attempts_feature_check", t.feature, providerAttemptFeatures),
    enumCheck("ai_provider_attempts_provider_check", t.provider, aiProviderIds),
    enumCheck("ai_provider_attempts_outcome_check", t.outcome, providerAttemptOutcomes),
    check(
      "ai_provider_attempts_completion_check",
      sql`${t.completedAt} IS NULL OR ${t.completedAt} >= ${t.startedAt}`,
    ),
    check(
      "ai_provider_attempts_origin_check",
      sql`(${t.feature} = 'assistant' AND ${t.conversationId} IS NOT NULL AND ${t.turnNumber} IS NOT NULL AND ${t.turnNumber} > 0 AND ${t.runId} IS NULL)
        OR (${t.feature} = 'ai_review' AND ${t.runId} IS NOT NULL AND ${t.conversationId} IS NULL AND ${t.turnNumber} IS NULL)`,
    ),
    check(
      "ai_provider_attempts_settlement_check",
      sql`(${t.outcome} IS NULL AND ${t.completedAt} IS NULL AND ${t.elapsedMs} IS NULL
          AND ${t.httpStatus} IS NULL AND ${t.requestId} IS NULL AND ${t.retryAfterMs} IS NULL
          AND ${t.inputTokens} IS NULL AND ${t.outputTokens} IS NULL AND ${t.cachedInputTokens} IS NULL AND ${t.returnedModel} IS NULL)
        OR (${t.outcome} IS NOT NULL AND ${t.completedAt} IS NOT NULL AND ${t.elapsedMs} IS NOT NULL)`,
    ),
    check(
      "ai_provider_attempts_identifier_check",
      sql`${t.requestedModel} COLLATE "C" ~ '^[A-Za-z0-9._:-]{1,200}$'
        AND (${t.requestId} IS NULL OR ${t.requestId} COLLATE "C" ~ '^[A-Za-z0-9._:-]{1,200}$')
        AND (${t.returnedModel} IS NULL OR ${t.returnedModel} COLLATE "C" ~ '^[A-Za-z0-9._:-]{1,200}$')`,
    ),
    check("ai_provider_attempts_http_status_check", sql`${t.httpStatus} BETWEEN 100 AND 599`),
    check("ai_provider_attempts_retry_after_check", sql`${t.retryAfterMs} BETWEEN 0 AND 86400000`),
    nonNegativeCheck("ai_provider_attempts_elapsed_check", t.elapsedMs),
    nonNegativeCheck("ai_provider_attempts_input_check", t.inputTokens),
    nonNegativeCheck("ai_provider_attempts_output_check", t.outputTokens),
    nonNegativeCheck("ai_provider_attempts_cached_check", t.cachedInputTokens),
    check(
      "ai_provider_attempts_cached_input_check",
      sql`${t.cachedInputTokens} IS NULL OR (${t.inputTokens} IS NOT NULL AND ${t.cachedInputTokens} <= ${t.inputTokens})`,
    ),
  ],
).enableRLS();

// A demo can expire or be reset before the spending window ends. Only its attribution is
// cleared on deletion; its charge continues to count toward the deployment's budget.
export const aiProviderSpend = pgTable(
  "ai_provider_spend",
  {
    attemptId: uuid("attempt_id").primaryKey(),
    demoOrganizationId: text("demo_organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    reservedAt: recordedAt("reserved_at"),
    amountMicros: bigint("amount_micros", { mode: "bigint" }).notNull(),
  },
  (t) => [
    index("ai_provider_spend_time_idx").on(t.reservedAt),
    index("ai_provider_spend_demo_organization_idx").on(t.demoOrganizationId),
    nonNegativeCheck("ai_provider_spend_amount_check", t.amountMicros),
  ],
).enableRLS();
