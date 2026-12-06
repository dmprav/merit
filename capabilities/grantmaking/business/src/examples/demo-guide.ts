import { commitmentOf } from "@merit/decisions/domain";
import { encodeMoney } from "@merit/money";

import {
  mapDemoGuideChapters,
  type ActivityDestination,
  type ApplicationDestination,
  type DemoGuideCandidate,
  type DemoGuideCandidates,
  type DemoGuideChapterId,
  type RoundDestination,
} from "../api/demo-guide";
import { exampleHarbourChoirRequest } from "./applications/example-harbour-choir";
import {
  exampleWorkshopOriginalRequest,
  exampleWorkshopSaturdays,
} from "./applications/example-workshop-saturdays";
import { exampleEndedBudget, exampleEndedCommitted } from "./ended-round/example-ended-round";
import { currentExampleDecision } from "./example-data";
import { exampleApplications, type ExampleApplicationLabel } from "./example-labels";

/** A workspace's stored IDs for the example rounds and their applications, by example label. */
export type ExampleRecordIds = {
  roundId: string;
  endedRoundId: string;
  applications: Record<string, string>;
};

type CatalogueEntry<K extends DemoGuideChapterId> = {
  candidate: (ids: ExampleRecordIds) => DemoGuideCandidate<K>["candidate"];
  facts: DemoGuideCandidate<K>["facts"];
};

const applicationReviews =
  (label: ExampleApplicationLabel) =>
  (ids: ExampleRecordIds): ApplicationDestination => {
    const applicationRef = ids.applications[label];
    if (!applicationRef) {
      throw new Error(`Missing seeded ID for application: ${label}`);
    }
    return { kind: "application", applicationRef, tab: "reviews" };
  };

const workspaceActivity = (): ActivityDestination => ({ kind: "activity" });

const endedRoundOverview = (ids: ExampleRecordIds): RoundDestination => ({
  kind: "round",
  roundRef: ids.endedRoundId,
});

/** Where each chapter of the guided demo leads, and the example amounts its sentence names. */
const demoGuideCatalogue: { [K in DemoGuideChapterId]: CatalogueEntry<K> } = {
  whatChanged: {
    candidate: applicationReviews(exampleApplications.workshopSaturdays),
    facts: {
      before: encodeMoney(exampleWorkshopOriginalRequest),
      after: encodeMoney(exampleWorkshopSaturdays.requested),
    },
  },
  citedAiReading: {
    candidate: applicationReviews(exampleApplications.rideTogether),
    facts: {},
  },
  commitWithinBudget: {
    candidate: applicationReviews(exampleApplications.harbourChoir),
    facts: {
      requested: encodeMoney(exampleHarbourChoirRequest),
      committed: encodeMoney(
        commitmentOf(currentExampleDecision(exampleApplications.neighbourTable)),
      ),
    },
  },
  seeTheTrail: { candidate: workspaceActivity, facts: {} },
  howLastRoundClosed: {
    candidate: endedRoundOverview,
    facts: {
      committed: encodeMoney(exampleEndedCommitted),
      budget: encodeMoney(exampleEndedBudget),
    },
  },
};

/** The chapters' candidate records in one workspace, named by the IDs its seed used. */
export const demoGuideCandidatesFor = (ids: ExampleRecordIds): DemoGuideCandidates => ({
  roundId: ids.roundId,
  chapters: mapDemoGuideChapters<"candidate">((id) => ({
    candidate: demoGuideCatalogue[id].candidate(ids),
    facts: demoGuideCatalogue[id].facts,
  })),
});
