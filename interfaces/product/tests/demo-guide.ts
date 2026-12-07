import {
  mapDemoGuideChapters,
  type DemoGuide,
  type DemoGuideCandidates,
  type DemoGuideChapterId,
} from "@merit/grantmaking/api";

const euros = (minorUnits: string) => ({ minorUnits, currency: "EUR" as const });

const example: DemoGuideCandidates = {
  roundId: "local-connections-example",
  chapters: {
    whatChanged: {
      candidate: { kind: "application", applicationRef: "workshop-example", tab: "reviews" },
      facts: { before: euros("1800000"), after: euros("2200000") },
    },
    citedAiReading: {
      candidate: { kind: "application", applicationRef: "ride-example", tab: "reviews" },
      facts: {},
    },
    commitWithinBudget: {
      candidate: { kind: "application", applicationRef: "choir-example", tab: "reviews" },
      facts: { requested: euros("3000000"), committed: euros("2400000") },
    },
    seeTheTrail: { candidate: { kind: "activity" }, facts: {} },
    howLastRoundClosed: {
      candidate: { kind: "round", roundRef: "ended-round-example" },
      facts: { committed: euros("2600000"), budget: euros("4000000") },
    },
  },
};

/** The fictional demo guide, built for every chapter ID, with any `missing` chapters unresolved. */
export const demoGuide = ({
  missing = [],
  meetingDate = "2027-01-26",
}: { missing?: readonly DemoGuideChapterId[]; meetingDate?: string | null } = {}): DemoGuide => ({
  roundRef: "round-1",
  meetingDate,
  chapters: mapDemoGuideChapters<"chapter">((id) => ({
    destination: missing.includes(id) ? null : example.chapters[id].candidate,
    facts: example.chapters[id].facts,
  })),
});

export const readyDemo = (workspaceSlug: string, guide = demoGuide()) => ({
  status: "ready" as const,
  workspaceSlug,
  expiresAt: "2027-01-25T12:00:00.000Z",
  guide,
});
