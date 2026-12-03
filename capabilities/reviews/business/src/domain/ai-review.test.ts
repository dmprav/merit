import { describe, expect, it } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import {
  aiQuestionLabels,
  aiReviewAvailability,
  aiReviewEntry,
  aiReviewInput,
  aiReviewLimits,
  aiReviewPrior,
  aiReviewOutputJsonSchema,
  aiReviewOutputSchema,
  verifyAiReviewOutput,
  type AiReviewRecord,
} from "./ai-review";

const first = "3f540e1d-ce19-4e97-aa88-9db6bbc4a476";
const second = "b0a19c10-5f4d-4b52-8bd5-2f1ae5a94c33";
const questionId = "282b068c-b066-4bbb-926c-4da54b0b1494";
const criteria = [
  { id: first, title: "Community connection", description: "Bringing people together." },
  { id: second, title: "Budget and value" },
];

const material = {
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

const input = aiReviewInput(material, criteria);

const section = (criterionId: string | null, claim = "venue") => ({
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

const output = {
  criteria: [section(first), section(second)],
  questions: ["Which venue will you book?"],
  reasoning: "The venue is not confirmed.",
  position: "Defer",
  amount: { minorUnits: "0", currency: "EUR" },
};

it("sends only the material version and the criteria, never anything else about the application", () => {
  expect(input).toEqual({
    application: {
      title: "Workshop Saturdays",
      applicant: "Saturday Repair Collective",
      requested: { minorUnits: "2200000", currency: "EUR" },
      requestedText: "22000.00 EUR",
      projectPeriod: "April–September 2027",
      submittedOn: null,
      answers: [
        {
          questionId,
          question: "Revised venue and funding request",
          response: material.submission.answers[0]!.response,
        },
      ],
    },
    criteria: [
      { id: first, title: "Community connection", description: "Bringing people together." },
      { id: second, title: "Budget and value", description: "" },
    ],
  });
  expect(JSON.stringify(input)).not.toContain("Hidden evidence passage");
});

it("sends no attached PDF, nor a filename, because the model reads only the entered fields", () => {
  const withPdfs = aiReviewInput(
    { ...material, pdfs: [{ id: "pdf-1", name: "Budget-SECRET.pdf" }] },
    criteria,
  );
  expect(withPdfs).toEqual(input);
  expect(JSON.stringify(withPdfs)).not.toContain("SECRET");
});

it("accepts verbatim quotes after collapsing whitespace and ignoring case", () => {
  const reply = {
    ...output,
    criteria: [
      {
        ...section(first),
        claims: [
          {
            text: "The venue is open",
            citations: [
              {
                source: questionId,
                part: "response",
                quote: "NO LONGER   available.\n the replacement venue",
              },
              { source: "title", part: null, quote: "workshop saturdays" },
              { source: "applicant", part: null, quote: "Saturday Repair Collective" },
              { source: "requested", part: null, quote: "22000.00 EUR" },
              { source: "projectPeriod", part: null, quote: "april–september 2027" },
              { source: "submittedOn", part: null, quote: "2027-03-02" },
            ],
          },
        ],
      },
      section(second),
    ],
  };
  const dated = aiReviewInput(
    { ...material, submission: { ...material.submission, submittedOn: "2027-03-02" } },
    criteria,
  );
  expect(verifyAiReviewOutput(dated, reply)).toMatchObject({ ok: true });
});

it.each([
  ["a paraphrase", { source: questionId, part: "response", quote: "The venue is not booked" }],
  [
    "a fabricated answer quote",
    { source: questionId, part: "response", quote: "private fabricated citation" },
  ],
  ["the wrong field", { source: "title", part: null, quote: "The replacement venue" }],
  ["an unknown question", { source: second, part: "response", quote: "The replacement venue" }],
  ["a one-character excerpt", { source: questionId, part: "response", quote: "T" }],
  [
    "a claim supported only by the question",
    { source: questionId, part: "question", quote: "Revised venue and funding request" },
  ],
  [
    "the question text cited as the answer",
    { source: questionId, part: "response", quote: "Revised venue and funding request" },
  ],
])("rejects the whole review for an unverifiable citation: %s", (_name, citation) => {
  const reply = {
    ...output,
    criteria: [
      { ...section(first), claims: [{ text: "Claim", citations: [citation] }] },
      section(second),
    ],
  };
  expect(verifyAiReviewOutput(input, reply)).toEqual({ ok: false, error: "unverifiable_citation" });
});

it.each([
  ["requested", "EUR"],
  ["submittedOn", "2027"],
  ["projectPeriod", "2027"],
])("cannot cite %s when the application does not state it", (source, quote) => {
  const unstated = aiReviewInput(
    {
      ...material,
      requested: null,
      submission: { ...material.submission, projectPeriod: undefined },
    },
    criteria,
  );
  const reply = {
    ...output,
    criteria: [
      {
        ...section(first),
        claims: [{ text: "Claim", citations: [{ source, part: null, quote }] }],
      },
      section(second),
    ],
  };
  expect(verifyAiReviewOutput(unstated, reply)).toEqual({
    ok: false,
    error: "unverifiable_citation",
  });
});

it("accepts the question as context alongside the applicant's response", () => {
  const reply = {
    ...output,
    criteria: [
      {
        ...section(first),
        claims: [
          {
            text: "The applicant has yet to confirm the revised venue.",
            citations: [
              {
                source: questionId,
                part: "question",
                quote: "Revised venue and funding request",
              },
              {
                source: questionId,
                part: "response",
                quote: "The replacement venue has not yet been booked.",
              },
            ],
          },
        ],
      },
      section(second),
    ],
  };
  expect(verifyAiReviewOutput(input, reply)).toMatchObject({ ok: true });
});

it("describes cents in the provider contract and rejects formatted money in a reply", () => {
  expect(aiReviewOutputJsonSchema).toHaveProperty(
    "properties.amount.properties.minorUnits.description",
    expect.stringContaining("cents"),
  );
  for (const minorUnits of ["22000.00", "22000.00 EUR", "€22000", "02200000"]) {
    expect(
      verifyAiReviewOutput(input, {
        ...output,
        position: "Fund",
        amount: { minorUnits, currency: "EUR" },
      }),
    ).toEqual({ ok: false, error: "invalid_output" });
  }
});

it("rejects a proposed amount above the amount the application requested", () => {
  expect(
    verifyAiReviewOutput(input, {
      ...output,
      position: "Fund",
      amount: { minorUnits: "2200001", currency: "EUR" },
    }),
  ).toEqual({ ok: false, error: "amount_exceeds_request" });
  expect(
    verifyAiReviewOutput(input, {
      ...output,
      position: "Fund",
      amount: { minorUnits: "2200000", currency: "EUR" },
    }),
  ).toMatchObject({ ok: true });
});

it("cannot cite a requested amount the application does not state", () => {
  const unstated = aiReviewInput({ ...material, requested: null }, criteria);
  const reply = {
    ...output,
    criteria: [
      {
        ...section(first),
        claims: [{ text: "Claim", citations: [{ source: "requested", part: null, quote: "EUR" }] }],
      },
      section(second),
    ],
  };
  expect(verifyAiReviewOutput(unstated, reply)).toEqual({
    ok: false,
    error: "unverifiable_citation",
  });
  expect(verifyAiReviewOutput(input, { ...output, criteria: "none" })).toEqual({
    ok: false,
    error: "invalid_output",
  });
});

it("requires exactly one entry for each current criterion, in criteria order", () => {
  for (const mismatched of [
    [section(second), section(first)],
    [section(first)],
    [section(first), section(second), section(null)],
    [section(first), section(first)],
  ]) {
    expect(verifyAiReviewOutput(input, { ...output, criteria: mismatched })).toEqual({
      ok: false,
      error: "criteria_mismatch",
    });
  }
});

it("uses one whole-application entry when the round has no criteria", () => {
  const bare = aiReviewInput(material, []);
  expect(verifyAiReviewOutput(bare, { ...output, criteria: [section(null)] })).toMatchObject({
    ok: true,
  });
  expect(verifyAiReviewOutput(bare, { ...output, criteria: [section(first)] })).toEqual({
    ok: false,
    error: "criteria_mismatch",
  });
});

it("reviews an application with no submitted answers", () => {
  const empty = aiReviewInput({ ...material, submission: undefined, requested: null }, criteria);
  expect(empty.application).toMatchObject({
    applicant: "",
    requested: null,
    requestedText: null,
    answers: [],
  });
  const reply = {
    ...output,
    criteria: criteria.map(({ id }) => ({ ...section(id), claims: [], gaps: ["No answers."] })),
  };
  expect(verifyAiReviewOutput(empty, reply)).toMatchObject({ ok: true });
});

it.each([
  ["a blank reasoning", { reasoning: "  " }],
  ["an overlong reasoning", { reasoning: "x".repeat(20001) }],
  [
    "too many questions",
    { questions: Array.from({ length: 21 }, (_, index) => `Question ${index}`) },
  ],
  ["a blank question", { questions: [" "] }],
  ["a funding position with no amount", { position: "Fund" }],
  [
    "a decline with an amount",
    { position: "Decline", amount: { minorUnits: "100", currency: "EUR" } },
  ],
  ["a negative amount", { position: "Fund", amount: { minorUnits: "-100", currency: "EUR" } }],
  ["a numeric score", { score: 7 }],
  ["an unknown position", { position: "Maybe" }],
])("rejects %s", (_name, change) => {
  expect(aiReviewOutputSchema.safeParse({ ...output, ...change }).success).toBe(false);
});

it.each([
  ["a reasoning", (nul: string) => ({ reasoning: `Unclear${nul}` })],
  ["a question", (nul: string) => ({ questions: [`Which venue${nul}?`] })],
  [
    "a gap",
    (nul: string) => ({
      criteria: [{ ...section(first), gaps: [`No dates${nul}`] }, section(second)],
    }),
  ],
  [
    "a strength",
    (nul: string) => ({
      criteria: [{ ...section(first), strengths: [`Clear${nul}`] }, section(second)],
    }),
  ],
  [
    "a weakness",
    (nul: string) => ({
      criteria: [{ ...section(first), weaknesses: [`Thin${nul}`] }, section(second)],
    }),
  ],
  [
    "a concern",
    (nul: string) => ({
      criteria: [{ ...section(first), concerns: [`Risk${nul}`] }, section(second)],
    }),
  ],
  [
    "a claim",
    (nul: string) => ({
      criteria: [
        {
          ...section(first),
          claims: [
            {
              text: `Venue${nul}`,
              citations: [{ source: questionId, part: "response", quote: "The replacement venue" }],
            },
          ],
        },
        section(second),
      ],
    }),
  ],
  [
    "a quote",
    (nul: string) => ({
      criteria: [
        {
          ...section(first),
          claims: [
            {
              text: "Venue",
              citations: [
                { source: questionId, part: "response", quote: `The replacement venue${nul}` },
              ],
            },
          ],
        },
        section(second),
      ],
    }),
  ],
])(
  "fails a reply with a NUL character in %s instead of leaving it to the database",
  (_name, change) => {
    expect(verifyAiReviewOutput(input, { ...output, ...change("") })).toMatchObject({ ok: true });
    expect(verifyAiReviewOutput(input, { ...output, ...change("\u0000") })).toEqual({
      ok: false,
      error: "invalid_output",
    });
  },
);

it("bounds list items, claims, citations and quotes", () => {
  const long = "x".repeat(2001);

  const overlong = (change: object) =>
    aiReviewOutputSchema.safeParse({
      ...output,
      criteria: [{ ...section(first), ...change }, section(second)],
    }).success;

  expect(overlong({ gaps: [long] })).toBe(false);
  expect(overlong({ gaps: Array.from({ length: 21 }, () => "Gap") })).toBe(false);
  expect(overlong({ claims: [{ text: "Claim", citations: [] }] })).toBe(false);
  expect(
    overlong({
      claims: [
        { text: "Claim", citations: [{ source: "title", part: null, quote: "q".repeat(501) }] },
      ],
    }),
  ).toBe(false);
  expect(overlong({ gaps: Array.from({ length: 20 }, () => "Gap") })).toBe(true);
});

describe("whole-review caps", () => {
  const claimWith = (citations: number) => ({
    text: "Claim",
    citations: Array.from({ length: citations }, () => ({
      source: "title",
      part: null,
      quote: "Workshop",
    })),
  });

  const sections = (change: object, count = 1) =>
    Array.from({ length: count }, (_, index) => ({
      ...section(index === 0 ? first : second),
      claims: [],
      ...change,
    }));

  const accepts = (criteriaSections: object[]) =>
    aiReviewOutputSchema.safeParse({ ...output, criteria: criteriaSections }).success;

  it("accepts a reply at both caps and rejects one item or citation over", () => {
    const items = aiReviewLimits.itemsPerReview;

    const gaps = (count: number) => Array.from({ length: count }, () => "Gap");

    // 20 sections of 20 gaps fill the item cap exactly; claims add to the same total.
    expect(accepts(sections({ gaps: gaps(20) }, items / 20))).toBe(true);
    expect(
      accepts([...sections({ gaps: gaps(20) }, items / 20), ...sections({ gaps: gaps(1) })]),
    ).toBe(false);
    expect(accepts(sections({ gaps: gaps(19), claims: [claimWith(1)] }, items / 20))).toBe(true);
    expect(
      accepts(sections({ gaps: gaps(19), claims: [claimWith(1), claimWith(1)] }, items / 20)),
    ).toBe(false);
  });

  it("caps citations across all claims", () => {
    const citations = aiReviewLimits.citationsPerReview;

    const perSection = (count: number) => ({
      claims: Array.from({ length: count / 10 }, () => claimWith(10)),
    });

    // 3 sections of 20 claims x 10 citations would be 600; stay under the item cap.
    expect(accepts(sections(perSection(200), citations / 200))).toBe(true);
    expect(
      accepts([
        ...sections(perSection(200), citations / 200),
        ...sections({ claims: [claimWith(1)] }),
      ]),
    ).toBe(false);
  });

  it("fails a reply over a cap as invalid output", () => {
    const over = sections({ gaps: Array.from({ length: 20 }, () => "Gap") }, 21);
    expect(verifyAiReviewOutput(input, { ...output, criteria: over })).toEqual({
      ok: false,
      error: "invalid_output",
    });
  });
});

it("treats a funding position as a positive amount and deferral as zero", () => {
  const accepts = (position: string, minorUnits: string) =>
    aiReviewOutputSchema.safeParse({
      ...output,
      position,
      amount: { minorUnits, currency: "EUR" },
    }).success;

  expect([
    accepts("Fund", "1"),
    accepts("Fund with a condition", "500"),
    accepts("Defer", "0"),
    accepts("Decline", "0"),
    accepts("Fund", "0"),
    accepts("Defer", "5"),
  ]).toEqual([true, true, true, true, false, false]);
});

it("applies the same consent and availability rules in a demo and a standard workspace", () => {
  const facts = {
    workspaceKind: "standard",
    withdrawn: false,
    providerConfigured: true,
    consent: true,
  } as const;
  expect(aiReviewAvailability(facts)).toBe("available");
  expect(aiReviewAvailability({ ...facts, consent: false })).toBe("consent_required");
  expect(aiReviewAvailability({ ...facts, providerConfigured: false })).toBe(
    "provider_unconfigured",
  );
  expect(aiReviewAvailability({ ...facts, roundEnded: true })).toBe("round_ended");
  expect(aiReviewAvailability({ ...facts, withdrawn: true })).toBe("withdrawn");
  expect(
    aiReviewAvailability({
      workspaceKind: "demo",
      withdrawn: true,
      providerConfigured: false,
      consent: false,
    }),
  ).toBe("withdrawn");
  expect(aiReviewAvailability({ ...facts, workspaceKind: "demo" })).toBe("available");
  expect(aiReviewAvailability({ ...facts, workspaceKind: "demo", consent: false })).toBe(
    "consent_required",
  );
});

it("ages an AI review with the same freshness policy as an assessment", () => {
  const record: AiReviewRecord = {
    id: "5a2cb9b7-4a6e-4f5a-a0f2-b0f3a1c0e100",
    applicationVersion: materialVersionSchema.parse(1),
    criteriaVersion: criteriaVersionSchema.parse(1),
    provider: "Example",
    model: "Prepared example",
    runBy: { userId: "dana", name: "Dana Reed" },
    provenance: { interface: "web" },
    recordedAt: "2027-01-18T10:00:00.000Z",
    position: "Defer",
    amount: { minorUnits: "0", currency: "EUR" },
    reasoning: "Reasoning",
    criteria: [
      {
        ...section(first),
        title: "Community connection",
        claims: section(first).claims.map((claim) => ({
          ...claim,
          citations: claim.citations.map((citation) => ({
            source: citation.source,
            quote: citation.quote,
            part: "response",
            label: "Venue",
          })),
        })),
      },
    ],
    questions: [],
    recordedCriteria: [{ id: first, title: "Community connection" }],
  };
  const current = {
    applicationVersion: materialVersionSchema.parse(1),
    criteriaVersion: criteriaVersionSchema.parse(1),
    criteria: [{ id: first, title: "Community connection" }],
  };
  expect(aiReviewEntry(record, current).freshness).toBe("current");
  expect(
    aiReviewEntry(record, { ...current, applicationVersion: materialVersionSchema.parse(2) })
      .freshness,
  ).toBe("outdated");
  expect(
    aiReviewEntry(record, { ...current, criteria: [{ id: first, title: "Renamed" }] }).freshness,
  ).toBe("outdated");
  expect(aiReviewEntry({ ...record, recordedCriteria: null }, current).freshness).toBe("unknown");
  expect(
    aiReviewEntry(record, {
      ...current,
      criteriaVersion: criteriaVersionSchema.parse(2),
    }).freshness,
  ).toBe("current");

  const recorded = {
    applicationVersion: record.applicationVersion,
    criteriaVersion: record.criteriaVersion,
    criteria: record.recordedCriteria,
  };
  expect(aiReviewPrior(undefined, current)).toBe("none");
  expect(aiReviewPrior(recorded, current)).toBe("current");
  expect(
    aiReviewPrior(recorded, { ...current, applicationVersion: materialVersionSchema.parse(2) }),
  ).toBe("outdated");
  expect(aiReviewPrior({ ...recorded, criteria: null }, current)).toBe("unknown");
});

it("labels each answer with the question the version read, and nothing for a field or an unknown ID", () => {
  const labels = aiQuestionLabels(material);
  expect(labels.get(questionId)).toBe("Revised venue and funding request");
  expect(labels.get("title")).toBeUndefined();
  expect(labels.get("5d1b1c0e-7d0f-4a52-9f27-0f4d4a0a3a11")).toBeUndefined();
  // An application with nothing submitted has no questions to label.
  const { submission: _submission, ...unsubmitted } = material;
  expect(aiQuestionLabels(unsubmitted).size).toBe(0);
});
