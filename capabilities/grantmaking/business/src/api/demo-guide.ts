import type { MoneyData } from "@merit/money";

/** The guided demo's chapters, in display order. */
export const demoGuideChapterIds = [
  "whatChanged",
  "citedAiReading",
  "commitWithinBudget",
  "seeTheTrail",
  "howLastRoundClosed",
] as const;

export type DemoGuideChapterId = (typeof demoGuideChapterIds)[number];

export type ApplicationDestination = {
  kind: "application";
  applicationRef: string;
  tab: "reviews";
};

/** A round's page, on its overview. */
export type RoundDestination = { kind: "round"; roundRef: string };

/** The workspace's Activity page. */
export type ActivityDestination = { kind: "activity" };

export type DemoGuideDestination = ApplicationDestination | RoundDestination | ActivityDestination;

/** Requires an entry of type `Value` for every chapter, so a new chapter ID fails to typecheck. */
type EveryChapter<Value, Entries extends Record<DemoGuideChapterId, Value>> = Entries;

type ChapterDestinations = EveryChapter<
  DemoGuideDestination,
  {
    whatChanged: ApplicationDestination;
    citedAiReading: ApplicationDestination;
    commitWithinBudget: ApplicationDestination;
    seeTheTrail: ActivityDestination;
    howLastRoundClosed: RoundDestination;
  }
>;

/** Amounts each chapter's sentence names, from the example data the seed also uses. */
type ChapterFacts = EveryChapter<
  Record<string, MoneyData>,
  {
    whatChanged: { before: MoneyData; after: MoneyData };
    citedAiReading: Record<never, never>;
    commitWithinBudget: { requested: MoneyData; committed: MoneyData };
    seeTheTrail: Record<never, never>;
    howLastRoundClosed: { committed: MoneyData; budget: MoneyData };
  }
>;

export type DemoGuideChapter<K extends DemoGuideChapterId> = {
  /** Null when the seeded record is missing or the actor cannot read the workspace. */
  destination: ChapterDestinations[K] | null;
  facts: ChapterFacts[K];
};

export type DemoGuide = {
  /** The example round when it exists in a workspace the actor works on; null otherwise. */
  roundRef: string | null;
  /** The round's committee meeting as a calendar date; null when the round is unresolved. */
  meetingDate: string | null;
  chapters: { [K in DemoGuideChapterId]: DemoGuideChapter<K> };
};

/** A record a chapter would open, before a read confirms it still exists. */
export type DemoGuideCandidate<K extends DemoGuideChapterId> = {
  candidate: ChapterDestinations[K];
  facts: ChapterFacts[K];
};

export type DemoGuideCandidates = {
  roundId: string;
  chapters: { [K in DemoGuideChapterId]: DemoGuideCandidate<K> };
};

/** The per-chapter entries `mapDemoGuideChapters` builds. */
interface ChapterEntries<K extends DemoGuideChapterId> {
  candidate: DemoGuideCandidate<K>;
  chapter: DemoGuideChapter<K>;
}

/** Builds one entry per chapter, keeping each chapter's own destination and fact types. */
export const mapDemoGuideChapters = <Entry extends keyof ChapterEntries<DemoGuideChapterId>>(
  entry: <K extends DemoGuideChapterId>(id: K) => ChapterEntries<K>[Entry],
) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.fromEntries widens keys to string; the entries come from every chapter ID with its own entry type.
  Object.fromEntries(demoGuideChapterIds.map((id) => [id, entry(id)])) as {
    [K in DemoGuideChapterId]: ChapterEntries<K>[Entry];
  };
