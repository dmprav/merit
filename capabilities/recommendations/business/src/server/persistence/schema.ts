import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

import { applicationCases, applicationMaterialForeignKey } from "@merit/applications/schema";
import { appUsers } from "@merit/auth/schema";
import {
  enumCheck,
  moneyMinorUnits,
  nonBlankCheck,
  nonNegativeMoney,
  positiveCheck,
  provenanceCheck,
  recordedAt,
  sqlStringList,
} from "@merit/db/schema";

import {
  fundingRecommendationPositions,
  recommendationPositions,
} from "../../domain/recommendation-outcome";

export const recommendationVersions = pgTable(
  "recommendation_versions",
  {
    caseId: text("case_id")
      .notNull()
      .references(() => applicationCases.id, { onDelete: "cascade" }),
    revision: integer().notNull(),
    applicationVersion: integer("material_version"),
    recordedDate: date("recorded_date"),
    position: text({ enum: recommendationPositions }).notNull(),
    allocationMinorUnits: moneyMinorUnits("allocation_minor_units").notNull(),
    allocationCurrency: text("allocation_currency").$type<"EUR">().notNull().default("EUR"),
    reasoning: text().notNull(),
    authorUserId: text("author_user_id"),
    authorName: text("author_name"),
    authorProvenanceInterface: text("author_provenance_interface"),
    authorProvenanceClientId: text("author_provenance_client_id"),
    actorUserId: text("actor_user_id").references(() => appUsers.id),
    provenanceInterface: text("provenance_interface"),
    provenanceClientId: text("provenance_client_id"),
    recordedAt: recordedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.revision] }),
    applicationMaterialForeignKey(t.caseId, t.applicationVersion),
    index("recommendation_versions_material_idx").on(t.caseId, t.applicationVersion),
    index("recommendation_versions_actor_user_idx").on(t.actorUserId),
    positiveCheck("recommendation_version_positive", t.revision),
    enumCheck("recommendation_position_check", t.position, recommendationPositions),
    check(
      "recommendation_allocation_check",
      sql`${nonNegativeMoney(t.allocationMinorUnits)} AND ${t.allocationCurrency} = 'EUR' AND ((${t.position} = 'Defer' AND ${t.allocationMinorUnits} = 0) OR (${t.position} IN (${sqlStringList(fundingRecommendationPositions)}) AND ${t.allocationMinorUnits} > 0))`,
    ),
    nonBlankCheck("recommendation_reasoning_check", t.reasoning),
    check(
      "recommendation_recorded_check",
      sql`(${t.recordedDate} IS NULL) = (${t.applicationVersion} IS NULL)`,
    ),
    check(
      "recommendation_author_check",
      sql`${t.authorName} IS NOT NULL OR (${t.authorUserId} IS NULL AND ${t.authorProvenanceInterface} IS NULL AND ${t.authorProvenanceClientId} IS NULL)`,
    ),
    provenanceCheck(
      "recommendation_author_provenance_check",
      t.authorProvenanceInterface,
      t.authorProvenanceClientId,
    ),
    provenanceCheck(
      "recommendation_provenance_check",
      t.provenanceInterface,
      t.provenanceClientId,
      {
        user: t.actorUserId,
      },
    ),
  ],
).enableRLS();
