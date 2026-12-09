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
  unique,
} from "drizzle-orm/pg-core";

import { applicationCases, applicationMaterialForeignKey } from "@merit/applications/schema";
import { appUsers } from "@merit/auth/schema";
import {
  enumCheck,
  moneyMinorUnits,
  nonBlankCheck,
  positiveCheck,
  provenanceCheck,
  recordedAt,
} from "@merit/db/schema";

import { commitsFunding, decisionOutcomes } from "../../domain/decision-outcome";

const fundingOutcomes = decisionOutcomes.filter(commitsFunding);
const nonFundingOutcomes = decisionOutcomes.filter((outcome) => !commitsFunding(outcome));
const conditionalOutcome = "Fund with conditions";

/** Append-only versions of the committee's decision for an application; the head is current. */
export const committeeDecisionVersions = pgTable(
  "committee_decision_versions",
  {
    caseId: text("case_id")
      .notNull()
      .references(() => applicationCases.id, { onDelete: "cascade" }),
    revision: integer().notNull(),
    outcome: text({ enum: decisionOutcomes }).notNull(),
    amountMinorUnits: moneyMinorUnits("amount_minor_units").notNull(),
    amountCurrency: text("amount_currency").$type<"EUR">().notNull().default("EUR"),
    conditions: text(),
    reason: text().notNull(),
    decidedBy: text("decided_by").notNull(),
    decisionDate: date("decision_date").notNull(),
    changeExplanation: text("change_explanation"),
    applicationVersion: integer("material_version"),
    actorUserId: text("actor_user_id").references(() => appUsers.id),
    actorName: text("actor_name").notNull(),
    provenanceInterface: text("provenance_interface"),
    provenanceClientId: text("provenance_client_id"),
    recordedAt: recordedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.revision] }),
    unique("committee_decision_versions_outcome_key").on(t.caseId, t.revision, t.outcome),
    applicationMaterialForeignKey(t.caseId, t.applicationVersion),
    index("committee_decision_versions_material_idx").on(t.caseId, t.applicationVersion),
    index("committee_decision_versions_actor_user_idx").on(t.actorUserId),
    positiveCheck("committee_decision_version_positive", t.revision),
    enumCheck("committee_decision_outcome_check", t.outcome, decisionOutcomes),
    check(
      "committee_decision_amount_check",
      sql`${t.amountMinorUnits} >= 0 AND ${t.amountMinorUnits} <> 'NaN' AND ${t.amountCurrency} = 'EUR' AND ((${t.outcome} IN ${nonFundingOutcomes} AND ${t.amountMinorUnits} = 0) OR (${t.outcome} IN ${fundingOutcomes} AND ${t.amountMinorUnits} > 0))`.inlineParams(),
    ),
    check(
      "committee_decision_conditions_check",
      sql`(${t.outcome} = 'Fund with conditions') = (${t.conditions} IS NOT NULL AND length(btrim(${t.conditions})) > 0)`,
    ),
    nonBlankCheck("committee_decision_reason_check", t.reason),
    nonBlankCheck("committee_decision_decided_by_check", t.decidedBy),
    check(
      "committee_decision_explanation_check",
      sql`(${t.revision} = 1) = (${t.changeExplanation} IS NULL) AND (${t.changeExplanation} IS NULL OR length(btrim(${t.changeExplanation})) > 0)`,
    ),
    provenanceCheck(
      "committee_decision_provenance_check",
      t.provenanceInterface,
      t.provenanceClientId,
      { user: t.actorUserId },
    ),
  ],
).enableRLS();

/** Meeting a condition records a new fact about the exact decision version. */
export const decisionConditionConfirmations = pgTable(
  "decision_condition_confirmations",
  {
    caseId: text("case_id").notNull(),
    decisionRevision: integer("decision_revision").notNull(),
    outcome: text({ enum: [conditionalOutcome] })
      .notNull()
      .default(conditionalOutcome),
    confirmedAt: recordedAt("confirmed_at"),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.decisionRevision] }),
    enumCheck("decision_condition_confirmations_outcome_check", t.outcome, [conditionalOutcome]),
    foreignKey({
      name: "decision_condition_confirmations_decision_fk",
      columns: [t.caseId, t.decisionRevision, t.outcome],
      foreignColumns: [
        committeeDecisionVersions.caseId,
        committeeDecisionVersions.revision,
        committeeDecisionVersions.outcome,
      ],
    }).onDelete("cascade"),
    index("decision_condition_confirmations_decision_idx").on(
      t.caseId,
      t.decisionRevision,
      t.outcome,
    ),
  ],
).enableRLS();
