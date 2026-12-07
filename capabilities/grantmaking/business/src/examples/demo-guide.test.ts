import { expect, it } from "vite-plus/test";

import { demoGuideChapterIds } from "../api/demo-guide";
import { demoGuideCandidatesFor } from "./demo-guide";

const ids = {
  roundId: "round-id",
  endedRoundId: "ended-round-id",
  applications: { A1: "table-id", A2: "ride-id", A3: "workshop-id", A4: "choir-id" },
};

it("names each chapter's record by its example label, in display order", () => {
  const candidates = demoGuideCandidatesFor(ids);

  expect(Object.keys(candidates.chapters)).toEqual([...demoGuideChapterIds]);
  expect(candidates).toEqual({
    roundId: "round-id",
    chapters: {
      whatChanged: {
        candidate: { kind: "application", applicationRef: "workshop-id", tab: "reviews" },
        facts: {
          before: { minorUnits: "1800000", currency: "EUR" },
          after: { minorUnits: "2200000", currency: "EUR" },
        },
      },
      citedAiReading: {
        candidate: { kind: "application", applicationRef: "ride-id", tab: "reviews" },
        facts: {},
      },
      commitWithinBudget: {
        candidate: { kind: "application", applicationRef: "choir-id", tab: "reviews" },
        facts: {
          requested: { minorUnits: "3000000", currency: "EUR" },
          committed: { minorUnits: "2400000", currency: "EUR" },
        },
      },
      seeTheTrail: { candidate: { kind: "activity" }, facts: {} },
      howLastRoundClosed: {
        candidate: { kind: "round", roundRef: "ended-round-id" },
        facts: {
          committed: { minorUnits: "2600000", currency: "EUR" },
          budget: { minorUnits: "4000000", currency: "EUR" },
        },
      },
    },
  });
});

it("refuses a workspace whose seed named no record for a chapter's example", () => {
  expect(() =>
    demoGuideCandidatesFor({
      ...ids,
      applications: { A1: "table-id", A3: "workshop-id", A4: "choir-id" },
    }),
  ).toThrow("Missing seeded ID for application: A2");
});
