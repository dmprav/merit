import type { Decision } from "@merit/decisions/domain";
import { fromMinorUnits, encodeMoney } from "@merit/money";

import { fundingRoundOverviewSchema } from "../domain/model";
import { exampleHarbourChoir } from "./applications/example-harbour-choir";
import { exampleWorkshopSaturdays } from "./applications/example-workshop-saturdays";
import { criteria, criteriaVersion1 } from "./example-criteria";
import { exampleApplications } from "./example-labels";

/** The committee meeting the authored example leads up to. */
export const exampleMeetingDate = "2027-01-26";

// Hand-authored fictional submissions and evidence shared by the demo, MCP, and local seed.
export const exampleRound = fundingRoundOverviewSchema.parse({
  id: "local-connections-2027",
  title: "Local Connections 2027",
  foundation: "Alder Foundation",
  purpose:
    "Local Connections supports activities that help adults in the local area build lasting social connections. The round focuses on shared experiences that give people a reason to meet regularly, particularly those who find it difficult to take part in community life. Proposals should explain who they hope to reach, how people will get involved, and what will help connections continue beyond the funded activity.",
  manager: "Dana Reed",
  currency: "EUR",
  budget: fromMinorUnits(6000000n),
  meetingDate: exampleMeetingDate,
  snapshotDate: "2027-01-18",
  decisionStatus: "Decisions pending",
  criteria: criteria,
  applications: [
    {
      id: exampleApplications.neighbourTable,
      title: "Neighbour Table",
      version: 1,
      requested: fromMinorUnits(2400000n),
      summary: "24 weekly meals with facilitated conversation, aiming to involve 60 residents.",
      submission: {
        version: 1,
        organization: "Neighbourhood Kitchen",
        contact: "Leah Martin",
        submittedOn: "2027-01-08",
        projectPeriod: "March–August 2027",
        answers: [
          {
            questionId: "ea6818f9-940d-417b-b094-ed0c0d145f5b",
            question: "Project overview",
            response:
              "Neighbour Table will bring local residents together for a weekly shared meal over 24 weeks. Each session combines cooking, a low-cost lunch and facilitated conversation. We aim to involve 60 residents across the programme, particularly adults living alone who do not currently attend community activities.",
          },
          {
            questionId: "31512cd2-519b-4baa-b9af-f8870df5c084",
            question: "Community need",
            response:
              "Our six-session pilot recorded 90 attendances. We did not count unique people, so this is not a measure of how many residents we reached. Of the 18 attendees who gave feedback, 14 said they would return. We will record unique participants and repeat attendance during the funded programme.",
          },
          {
            questionId: "6cf6d5da-fb0f-4da3-9268-49f572a9c7b7",
            question: "Delivery plan",
            response:
              "The community hall has confirmed all 24 dates. Our coordinator and eight volunteers will prepare the meals and welcome participants. Local community groups will help us reach residents who may be reluctant to attend on their own. Funding covers food, coordination, room hire and volunteer support.",
          },
          {
            questionId: "e327abe8-f952-4789-ac6d-3a6e5e02d8f4",
            question: "Submitted budget breakdown (EUR)",
            response:
              "Food and supplies: €9600.00\nProject coordinator: €8400.00\nHall hire: €3600.00\nVolunteer training and travel: €2400.00",
          },
        ],
      },
      evidence: [
        {
          version: 1,
          passage:
            "Our six-session pilot recorded 90 attendances. We did not count unique people. In feedback from 18 attendees, 14 said they would return. The community hall has confirmed all 24 dates, and our coordinator and eight volunteers will run them.",
        },
      ],
      managerRecommendation: {
        position: "Fund",
        allocation: fromMinorUnits(2400000n),
        reasoning: "Request simple reporting on unique participants and repeat attendance.",
        recorded: {
          date: "2027-01-16",
          applicationVersion: 1,
        },
        author: {
          name: "Dana Reed",
        },
      },
      attention: [],
      intakeStatus: "ready",
      contactId: "9653d408-81b5-5872-b176-d4e161d7754a",
      reviews: {
        revision: 0,
        requests: [
          {
            id: "865d9499-383d-51ad-b77c-443d996cfc1f",
            contactId: "35a69acf-adc5-5755-bc82-64726ae3e83c",
            reviewer: "Sam Morgan",
            applicationVersion: 1,
            criteriaVersion: 1,
            criteria: criteriaVersion1,
            status: "received",
            recorder: null,
            closedBy: null,
          },
          {
            id: "d5c9141b-2628-50c7-9748-e066a8403b1d",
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
            id: "c58ea4b5-f34c-5419-a79d-a4cb24d69c35",
            contactId: "35a69acf-adc5-5755-bc82-64726ae3e83c",
            reviewer: "Sam Morgan",
            requestId: "865d9499-383d-51ad-b77c-443d996cfc1f",
            previousId: null,
            versions: [
              {
                content: {
                  applicationVersion: 1,
                  criteriaVersion: 1,
                  date: "2027-01-14",
                  position: "Fund",
                  amount: encodeMoney(fromMinorUnits(2400000n)),
                  reasoning:
                    "The pilot and delivery arrangements support the proposal. Distinguish the reach estimate from the pilot's attendance count.",
                  observations: [],
                },
                criteria: criteriaVersion1,
                recorder: null,
                note: "",
              },
            ],
          },
          {
            id: "4cf223f0-93e0-5fb4-8fcf-85395283057b",
            contactId: "fcb9c38a-72df-5845-bfb7-2060022f1beb",
            reviewer: "Jules Patel",
            requestId: "d5c9141b-2628-50c7-9748-e066a8403b1d",
            previousId: null,
            versions: [
              {
                content: {
                  applicationVersion: 1,
                  criteriaVersion: 2,
                  date: "2027-01-15",
                  position: "Fund",
                  amount: encodeMoney(fromMinorUnits(2400000n)),
                  reasoning:
                    "Costs are explained and the plan is practical. Track unique participants and repeat attendance.",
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
    },
    {
      id: exampleApplications.rideTogether,
      title: "Ride Together",
      version: 1,
      requested: fromMinorUnits(2800000n),
      summary:
        "40 shared trips to local activities for adults who cannot readily travel independently.",
      submission: {
        version: 1,
        organization: "Community Routes",
        contact: "Owen Clarke",
        submittedOn: "2027-01-09",
        projectPeriod: "April–November 2027",
        answers: [
          {
            questionId: "36aea6a2-7b4a-4a5e-8477-125ca5a9df7a",
            question: "Project overview",
            response:
              "Ride Together will provide 40 shared trips to local activities for adults who cannot readily travel independently. Participants will be able to book a place through our coordinator, with support for people who do not use online booking. We want the journeys to help people build regular connections as well as reach an activity.",
          },
          {
            questionId: "175e707e-8d89-4651-bd08-69146f9aa638",
            question: "Community need",
            response:
              "In our survey of 32 prospective participants, 25 had missed an activity because they could not arrange transport. Respondents described relying on relatives or paying for individual taxis. We will use the first bookings to identify the most useful routes and activities.",
          },
          {
            questionId: "e2464d09-3011-403c-997c-fe283eb1d51f",
            question: "Delivery plan",
            response:
              "Our transport provider has discussed an accessible vehicle with us; dates and availability are not yet confirmed. The coordinator will agree routes, accessibility requirements and pickup arrangements before bookings open. The transport budget is provisional until we have written confirmation from the provider.",
          },
          {
            questionId: "a52bcc23-89f2-43e3-9a21-d79e1dba80c1",
            question: "Submitted budget breakdown (EUR)",
            response:
              "Accessible transport: €20000.00\nTrip coordination: €5000.00\nVolunteer travel and training: €2000.00\nOutreach and booking materials: €1000.00",
          },
        ],
      },
      evidence: [
        {
          version: 1,
          passage:
            "A survey of 32 prospective participants found that 25 had missed an activity because they could not arrange transport. Our transport provider has discussed an accessible vehicle with us; dates and availability are not yet confirmed.",
        },
      ],
      managerRecommendation: {
        position: "Fund with a condition",
        allocation: fromMinorUnits(2800000n),
        reasoning:
          "Reserve funding because the survey shows a clear need. The award proceeds only after written provider confirmation; keep Jules's preference for waiting visible.",
        recorded: {
          date: "2027-01-17",
          applicationVersion: 1,
        },
        author: {
          name: "Dana Reed",
        },
      },
      attention: ["Reviewers disagree on when to commit", "Written provider confirmation missing"],
      intakeStatus: "ready",
      contactId: "945e3a2d-aba9-552d-a448-68626973716c",
      reviews: {
        revision: 0,
        requests: [
          {
            id: "0a93f345-b11a-5cb9-ae94-34fb191330bf",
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
            id: "531f58d2-e4d6-5a8c-ad7f-872ec2157226",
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
            id: "0bfbed25-17c1-58ea-ba16-f50bc05c120a",
            contactId: "35a69acf-adc5-5755-bc82-64726ae3e83c",
            reviewer: "Sam Morgan",
            requestId: "0a93f345-b11a-5cb9-ae94-34fb191330bf",
            previousId: null,
            versions: [
              {
                content: {
                  applicationVersion: 1,
                  criteriaVersion: 2,
                  date: "2027-01-15",
                  position: "Fund with a condition",
                  amount: encodeMoney(fromMinorUnits(2800000n)),
                  reasoning:
                    "Obtain written vehicle availability for the planned trips before the award proceeds.",
                  observations: [],
                },
                criteria: criteria,
                recorder: null,
                note: "",
              },
            ],
          },
          {
            id: "63bd950f-49e5-505f-9b64-ff74e1979d43",
            contactId: "fcb9c38a-72df-5845-bfb7-2060022f1beb",
            reviewer: "Jules Patel",
            requestId: "531f58d2-e4d6-5a8c-ad7f-872ec2157226",
            previousId: null,
            versions: [
              {
                content: {
                  applicationVersion: 1,
                  criteriaVersion: 2,
                  date: "2027-01-16",
                  position: "Defer",
                  amount: encodeMoney(fromMinorUnits(0n)),
                  reasoning:
                    "Demand is supported, but delivery depends on an unconfirmed provider. Confirm the arrangement before making a funding commitment.",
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
    },
    exampleWorkshopSaturdays,
    exampleHarbourChoir,
  ],
  criteriaVersion: 2,
  criteriaHistory: [
    {
      version: 1,
      criteria: criteriaVersion1,
    },
    {
      version: 2,
      criteria: criteria,
    },
  ],
});

/**
 * Dana Reed's two recorded changes to the round, dated like the rest of the example. The budget
 * was cut before the first submission; the criteria were revised after Sam Morgan assessed
 * Neighbour Table and before the seed day.
 */
export const exampleRoundChanges = {
  budget: {
    before: fromMinorUnits(7000000n),
    reason: "The trustees moved €10,000 to the winter hardship fund.",
    recordedAt: "2027-01-05T10:00:00Z",
  },
  criteria: { recordedAt: "2027-01-14T18:00:00Z" },
};

/** The month the earliest example project starts, after the committee meets. */
export const exampleProjectsStart = "2027-03-01";

/** An amendment to an example decision: a later version of it, recorded by the same recorder. */
type ExampleDecisionAmendment = Omit<Decision, "recordedAt" | "applicationVersion">;

/**
 * The chair funded Neighbour Table in full from ready material under delegated authority, which
 * commits €24,000 of the €60,000 budget.
 */
const exampleNeighbourTableDecision: Omit<Decision, "recordedAt"> = {
  outcome: "Fund",
  amount: fromMinorUnits(2400000n),
  conditions: "",
  reason:
    "The chair approved the full request before the meeting so Neighbour Table could keep its hall booking, and asked for simple reporting on repeat attendance.",
  decidedBy: "Committee chair, under delegated authority",
  decisionDate: "2027-01-16",
  recorder: { name: "Dana Reed" },
  applicationVersion: 1,
};

/**
 * The chair added a condition to Neighbour Table's funding the next day. The amount is unchanged,
 * so the round still commits €24,000. A seeded copy replays it as an amendment, recorded that
 * afternoon by Dana Reed.
 */
export const exampleNeighbourTableAmendment: ExampleDecisionAmendment = {
  outcome: "Fund with conditions",
  amount: exampleNeighbourTableDecision.amount,
  reason: exampleNeighbourTableDecision.reason,
  decidedBy: exampleNeighbourTableDecision.decidedBy,
  recorder: exampleNeighbourTableDecision.recorder,
  conditions: "Confirm the venue's food hygiene rating before the first session.",
  decisionDate: "2027-01-17",
  changeExplanation:
    "The chair added a condition after the hall's food hygiene inspection was rescheduled.",
};

/**
 * Decisions recorded before the committee meets, by application: the original decision, then its
 * amendments in the order they were made. A seeded copy moves the decision dates with the rest of
 * the example and records each that afternoon, so the seeded decisions are ones the form accepts.
 */
export const exampleDecisionHistory: Record<
  string,
  readonly [Omit<Decision, "recordedAt">, ...ExampleDecisionAmendment[]]
> = {
  [exampleApplications.neighbourTable]: [
    exampleNeighbourTableDecision,
    exampleNeighbourTableAmendment,
  ],
};

/** The decision in force for an application: the last version in its history. */
export const currentExampleDecision = (applicationId: string) => {
  const current = exampleDecisionHistory[applicationId]?.at(-1);
  if (!current) {
    throw new Error(`The example has no decision for application ${applicationId}`);
  }
  return current;
};
