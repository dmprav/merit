export const first = "3f540e1d-ce19-4e97-aa88-9db6bbc4a476";

export const questionId = "282b068c-b066-4bbb-926c-4da54b0b1494";

export const material = {
  title: "Workshop Saturdays",
  version: 2,
  requested: { minorUnits: "2200000", currency: "EUR" },
  submission: {
    version: 2,
    organization: "Saturday Repair Collective",
    projectPeriod: "April–September 2027",
    answers: [
      {
        questionId,
        question: "Revised venue and funding request",
        response:
          "The free venue is no longer available.\nThe replacement venue has not yet been booked.",
      },
    ],
  },
  evidence: [{ version: 2, passage: "Hidden evidence passage" }],
};

export const section = (criterionId: string | null, claim = "venue") => ({
  criterionId,
  claims: [
    {
      text: `About the ${claim}`,
      citations: [
        {
          source: questionId,
          part: "response",
          quote: "The replacement venue has not yet been booked",
        },
      ],
    },
  ],
  gaps: [],
  strengths: [],
  weaknesses: [],
  concerns: [],
});
