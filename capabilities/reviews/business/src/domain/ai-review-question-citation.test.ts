import { expect, it } from "vite-plus/test";

import { aiReviewInput, verifyAiReviewOutput } from "./ai-review";

const criterionId = "3f540e1d-ce19-4e97-aa88-9db6bbc4a476";
const questionId = "282b068c-b066-4bbb-926c-4da54b0b1494";

const material = {
  title: "Workshop Saturdays",
  version: 1,
  requested: null,
  submission: {
    version: 1,
    organization: "Saturday Repair Collective",
    answers: [
      {
        questionId,
        question: "Describe how you will reach 500 schools",
        response: "We have no outreach plan yet.",
      },
    ],
  },
  evidence: [],
};

it("rejects a quote taken from the funder's question rather than the applicant's answer", () => {
  const input = aiReviewInput(material, [{ id: criterionId, title: "Reach" }]);
  const reply = {
    criteria: [
      {
        criterionId,
        claims: [
          {
            text: "The project reaches 500 schools",
            citations: [{ source: questionId, quote: "reach 500 schools" }],
          },
        ],
        gaps: [],
        strengths: [],
        weaknesses: [],
        concerns: [],
      },
    ],
    questions: [],
    reasoning: "Strong reach.",
    position: "Defer",
    amount: { minorUnits: "0", currency: "EUR" },
  };

  expect(verifyAiReviewOutput(input, reply)).toEqual({ ok: false, error: "unverifiable_citation" });
});
