import { expect, it } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import { first, material, questionId, section } from "../../../tests/ai-review-domain-fixtures";
import {
  aiQuestionLabels,
  aiReviewAvailability,
  aiReviewEntry,
  aiReviewPrior,
  type AiReviewRecord,
} from "./ai-review";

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
