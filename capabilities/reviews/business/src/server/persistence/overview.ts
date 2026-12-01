import { sql, type SQLWrapper } from "drizzle-orm";

import type { Database } from "@merit/db";
import { criteriaVersions, criteriaVersionItems } from "@merit/rounds/schema";

import { currentReviewEntries } from "./summary-entries";

// Matches sameCriteria: ordered titles and descriptions, ignoring IDs and version numbers.
const criteriaContent = (round: SQLWrapper, version: SQLWrapper) => sql`(
  select coalesce(jsonb_agg(jsonb_build_array(i.title, coalesce(i.description, '')) order by i.position), '[]'::jsonb)
  from ${criteriaVersionItems} i where i.round_id = ${round} and i.version = ${version}
)`;

const knownCriteria = (round: SQLWrapper, version: SQLWrapper) => sql`exists (
  select 1 from ${criteriaVersions} c where c.round_id = ${round} and c.version = ${version}
)`;

export const reviewStatuses = (
  caseId: SQLWrapper,
  materialVersion: SQLWrapper,
  roundId: SQLWrapper,
  criteriaVersion: SQLWrapper,
) => {
  const current = criteriaContent(roundId, criteriaVersion);
  const recorded = criteriaContent(sql`basis.criteria_round_id`, sql`basis.criteria_version`);
  const known = knownCriteria(sql`basis.criteria_round_id`, sql`basis.criteria_version`);
  return sql`(
      -- Materialize the facts once per entry. Otherwise each aggregate FILTER can inline
      -- the criteria subqueries and their row-security policies into another copy of the plan.
      with facts as materialized (
        select basis.id, basis.assessment_version, basis.material_version, basis.outstanding,
          ${known} as known_criteria, ${recorded} <> ${current} as criteria_differ
        from ${currentReviewEntries(caseId)}
      )
      select id, assessment_version, case
        when outstanding then 'outstanding'
        when material_version <> ${materialVersion} or (known_criteria and criteria_differ) then 'outdated'
        when material_version is null or not known_criteria then 'unknown'
        else 'current'
      end as status, (known_criteria and criteria_differ) as criteria_changed, known_criteria, outstanding
      from facts
    ) statuses`;
};

/** Bounded summary projection; latest, non-superseded assessments plus outstanding requests.
 * A known difference wins over unknown facts, as in reviewFreshness/assessmentStatus. */
export const reviewOverview = (
  db: Database,
  caseId: SQLWrapper,
  materialVersion: SQLWrapper,
  roundId: SQLWrapper,
  criteriaVersion: SQLWrapper,
) => {
  return db
    .select({
      current: sql<number>`count(*) filter (where status = 'current')::integer`.as(
        "review_current",
      ),
      outdated: sql<number>`count(*) filter (where status = 'outdated')::integer`.as(
        "review_outdated",
      ),
      outstanding: sql<number>`count(*) filter (where status = 'outstanding')::integer`.as(
        "review_outstanding",
      ),
      unknown: sql<number>`count(*) filter (where status = 'unknown')::integer`.as(
        "review_unknown",
      ),
      criteriaChanged: sql<boolean>`coalesce(bool_or(criteria_changed), false)`.as(
        "criteria_changed",
      ),
      criteriaAssessments:
        sql<number>`count(*) filter (where known_criteria and not outstanding)::integer`.as(
          "criteria_assessments",
        ),
      criteriaRequests:
        sql<number>`count(*) filter (where known_criteria and outstanding)::integer`.as(
          "criteria_requests",
        ),
    })
    .from(reviewStatuses(caseId, materialVersion, roundId, criteriaVersion))
    .as("review_overview");
};
