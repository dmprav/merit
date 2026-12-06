import { fromMinorUnits, encodeMoney } from "@merit/money";

import { criteria } from "../example-criteria";
import { exampleApplications } from "../example-labels";

/**
 * Harbour Community Choir asks for €30,000, and both reviewers suggest €18,000. It has no
 * recommendation and no decision, so the visitor can make the round's budget call: recommending
 * €18,000 leaves €10,000 over the €8,000 still uncommitted after the other recommendations.
 */
export const exampleHarbourChoirRequest = fromMinorUnits(3000000n);

export const exampleHarbourChoir = {
  id: exampleApplications.harbourChoir,
  title: "Harbour Choir",
  version: 1,
  requested: exampleHarbourChoirRequest,
  summary: "Weekly open rehearsals and a summer harbour concert for older adults who live alone.",
  submission: {
    version: 1,
    organization: "Harbour Community Choir",
    contact: "Priya Nair",
    submittedOn: "2027-01-11",
    projectPeriod: "April–September 2027",
    answers: [
      {
        questionId: "92de3dd0-e35b-421b-8d3b-e798c067b4e0",
        question: "Project overview",
        response:
          "Harbour Choir will run weekly open rehearsals and a summer harbour concert for older adults who live alone. Nobody needs to audition or read music, and newcomers can join at any rehearsal. The concert gives the group a shared goal to work towards and an evening to invite friends and neighbours to.",
      },
      {
        questionId: "ae26fe0c-7586-463c-8354-84c0fa1f9b9a",
        question: "Community need",
        response:
          "Our existing choir of 22 members is full, and 15 older residents are on its waiting list. Of the 9 members who live alone, 7 told us the weekly rehearsal is the one regular thing in their week. We will invite people through the library and the harbour-side housing scheme.",
      },
      {
        questionId: "40027827-5edd-469a-81ed-01219e33d997",
        question: "Delivery plan",
        response:
          "Our conductor and accompanist are available for all 26 weekly rehearsals. The parish hall has offered Tuesday afternoons, and the harbour authority has provisionally agreed a date for the concert. Members who cannot travel independently will share minibus journeys arranged by a volunteer.",
      },
      {
        questionId: "441011b2-bd11-464f-a032-6edfddf86ede",
        question: "Submitted budget breakdown (EUR)",
        response:
          "Conductor: €12000.00\nAccompanist: €6000.00\nRehearsal venue hire: €5000.00\nMembers' transport: €4000.00\nMusic and printing: €1500.00\nConcert costs: €1500.00",
      },
    ],
  },
  evidence: [
    {
      version: 1,
      passage:
        "Our existing choir of 22 members is full, and 15 older residents are on its waiting list. Of the 9 members who live alone, 7 told us the weekly rehearsal is the one regular thing in their week. The harbour authority has provisionally agreed a date for the concert.",
    },
  ],
  managerRecommendation: null,
  attention: [],
  intakeStatus: "ready",
  contactId: "6c6cd597-4dcb-5042-a453-7ee6ca4ff609",
  reviews: {
    revision: 0,
    requests: [
      {
        id: "44c1e35d-2794-5fca-9da1-7862862719e6",
        contactId: "35a69acf-adc5-5755-bc82-64726ae3e83c",
        reviewer: "Sam Morgan",
        applicationVersion: 1,
        criteriaVersion: 2,
        criteria: criteria,
        status: "received",
        recorder: null,
        closedBy: null,
      },
      {
        id: "164f866d-47a1-53a8-b1e7-09b7053100d8",
        contactId: "fcb9c38a-72df-5845-bfb7-2060022f1beb",
        reviewer: "Jules Patel",
        applicationVersion: 1,
        criteriaVersion: 2,
        criteria: criteria,
        status: "received",
        recorder: null,
        closedBy: null,
      },
    ],
    assessments: [
      {
        id: "111c951d-26f4-5d42-873d-01cbf84dc3eb",
        contactId: "35a69acf-adc5-5755-bc82-64726ae3e83c",
        reviewer: "Sam Morgan",
        requestId: "44c1e35d-2794-5fca-9da1-7862862719e6",
        previousId: null,
        versions: [
          {
            content: {
              applicationVersion: 1,
              criteriaVersion: 2,
              date: "2027-01-15",
              position: "Fund with a condition",
              amount: encodeMoney(fromMinorUnits(1800000n)),
              reasoning:
                "Fund the conductor and accompanist (€18,000), who make the weekly rehearsals possible for the people the round most wants to reach. Condition: the choir confirms how it will cover the venue and members' transport. The concert is not core to the round.",
              observations: [],
            },
            criteria: criteria,
            recorder: null,
            note: "",
          },
        ],
      },
      {
        id: "641abb5f-aaeb-54d6-a84c-cc9d825d3e21",
        contactId: "fcb9c38a-72df-5845-bfb7-2060022f1beb",
        reviewer: "Jules Patel",
        requestId: "164f866d-47a1-53a8-b1e7-09b7053100d8",
        previousId: null,
        versions: [
          {
            content: {
              applicationVersion: 1,
              criteriaVersion: 2,
              date: "2027-01-16",
              position: "Fund",
              amount: encodeMoney(fromMinorUnits(1800000n)),
              reasoning:
                "The need is clear and the plan is ready, but the conductor's fee is high for weekly sessions. A smaller award still delivers the rehearsals.",
              observations: [],
            },
            criteria: criteria,
            recorder: null,
            note: "",
          },
        ],
      },
    ],
  },
};
