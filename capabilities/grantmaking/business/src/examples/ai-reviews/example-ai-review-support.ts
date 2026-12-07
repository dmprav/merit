import { aiReviewOutputSchema, type AiReviewOutput } from "@merit/reviews/domain";

import { exampleRound } from "../example-data";

// The review schema rejects a missing criterion ID when the module loads.
export const [
  exampleCriterionConnection,
  exampleCriterionDemand,
  exampleCriterionReadiness,
  exampleCriterionBudget,
] = exampleRound.criteria.map(({ id }) => id);

const fieldSources = new Set(["title", "applicant", "requested", "projectPeriod", "submittedOn"]);

type PreparedCitation = { source: string; part?: "question" | "response" | null };

type PreparedReview = {
  criteria: { claims: { citations: PreparedCitation[] }[] }[];
};

/** Prepared reviews quote an answer's response, and a field citation quotes that field. */
export const preparedReview = <T extends PreparedReview>(value: T): AiReviewOutput => {
  for (const section of value.criteria) {
    for (const claim of section.claims) {
      for (const citation of claim.citations) {
        citation.part = fieldSources.has(citation.source) ? null : "response";
      }
    }
  }
  return aiReviewOutputSchema.parse(value);
};
