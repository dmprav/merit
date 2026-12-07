import {
  exampleCriterionBudget,
  exampleCriterionConnection,
  exampleCriterionDemand,
  exampleCriterionReadiness,
  preparedReview,
} from "./example-ai-review-support";

/** Harbour Choir's prepared review. Every quote is verbatim from its example material. */
export const exampleHarbourChoirAiReview = preparedReview({
  criteria: [
    {
      criterionId: exampleCriterionConnection,
      claims: [
        {
          text: "Open rehearsals give older adults who live alone a regular place to meet.",
          citations: [
            {
              source: "92de3dd0-e35b-421b-8d3b-e798c067b4e0",
              quote:
                "weekly open rehearsals and a summer harbour concert for older adults who live alone",
            },
            {
              source: "ae26fe0c-7586-463c-8354-84c0fa1f9b9a",
              quote: "the weekly rehearsal is the one regular thing in their week",
            },
          ],
        },
      ],
      gaps: [],
      strengths: [
        "No audition or music reading is needed, so newcomers can join at any rehearsal.",
      ],
      weaknesses: [],
      concerns: [],
    },
    {
      criterionId: exampleCriterionDemand,
      claims: [
        {
          text: "A waiting list shows demand beyond the current choir.",
          citations: [
            {
              source: "ae26fe0c-7586-463c-8354-84c0fa1f9b9a",
              quote: "15 older residents are on its waiting list",
            },
          ],
        },
      ],
      gaps: ["The application does not say how many of the 15 live alone."],
      strengths: ["Evidence comes from the choir's own members."],
      weaknesses: ["The figures come from one small choir."],
      concerns: [],
    },
    {
      criterionId: exampleCriterionReadiness,
      claims: [
        {
          text: "The people and the rehearsal venue are in place; the concert date is provisional.",
          citations: [
            {
              source: "40027827-5edd-469a-81ed-01219e33d997",
              quote: "The parish hall has offered Tuesday afternoons",
            },
            {
              source: "40027827-5edd-469a-81ed-01219e33d997",
              quote: "the harbour authority has provisionally agreed a date for the concert",
            },
          ],
        },
      ],
      gaps: ["The concert date is not confirmed."],
      strengths: ["Conductor and accompanist are available for every rehearsal."],
      weaknesses: [],
      concerns: [],
    },
    {
      criterionId: exampleCriterionBudget,
      claims: [
        {
          text: "The conductor is the largest cost, and the concert is a small part of the request.",
          citations: [
            { source: "requested", quote: "30000.00 EUR" },
            {
              source: "441011b2-bd11-464f-a032-6edfddf86ede",
              quote: "Conductor: €12000.00",
            },
            {
              source: "441011b2-bd11-464f-a032-6edfddf86ede",
              quote: "Concert costs: €1500.00",
            },
          ],
        },
      ],
      gaps: ["The conductor's fee per rehearsal is not shown."],
      strengths: ["The itemised budget accounts for the whole request."],
      weaknesses: [],
      concerns: ["The conductor's fee is two-fifths of the request."],
    },
  ],
  questions: [
    "How many of the 15 people on the waiting list live alone?",
    "When will the harbour authority confirm the concert date?",
    "What is the conductor's fee for each rehearsal?",
  ],
  reasoning:
    "The rehearsals reach the people the round most wants to, and the choir is ready to start. A smaller award of €18,000 that covers the conductor and accompanist keeps the weekly rehearsals running. The concert is not core to the round and its date is provisional, so make the award conditional on that being settled.",
  position: "Fund with a condition",
  amount: { minorUnits: "1800000", currency: "EUR" },
});
