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
import { currentExampleDecision } from "./example-data";
import { exampleApplications, type ExampleApplicationLabel } from "./example-labels";
import {
  exampleWorkshopOriginalRequest,
  exampleWorkshopSaturdays,
} from "./example-workshop-saturdays";

/** A workspace's stored IDs for the example round and its applications, by example label. */
export type ExampleRecordIds = { roundId: string; applications: Record<string, string> };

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

const roundApplications = (ids: ExampleRecordIds): RoundDestination => ({
  kind: "round",
  roundRef: ids.roundId,
  section: "applications",
});

const workspaceActivity = (): ActivityDestination => ({ kind: "activity" });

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
    candidate: roundApplications,
    facts: {
      committed: encodeMoney(
        commitmentOf(currentExampleDecision(exampleApplications.neighbourTable)),
      ),
    },
  },
  seeTheTrail: { candidate: workspaceActivity, facts: {} },
};

/** The chapters' candidate records in one workspace, named by the IDs its seed used. */
export const demoGuideCandidatesFor = (ids: ExampleRecordIds): DemoGuideCandidates => ({
  roundId: ids.roundId,
  chapters: mapDemoGuideChapters<"candidate">((id) => ({
    candidate: demoGuideCatalogue[id].candidate(ids),
    facts: demoGuideCatalogue[id].facts,
  })),
});
