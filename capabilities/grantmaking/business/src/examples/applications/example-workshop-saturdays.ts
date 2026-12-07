import type { PdfSample } from "@merit/applications/domain";
import { fromMinorUnits, encodeMoney } from "@merit/money";

import { criteria } from "../example-criteria";
import { exampleApplications } from "../example-labels";

/** The request before the free venue fell through. */
export const exampleWorkshopOriginalRequest = fromMinorUnits(1800000n);

/** When Tomás Byrne recorded each material version, before any seeded shift of the example's dates. */
export const exampleWorkshopMaterialRecordedAt = {
  original: "2027-01-08T12:00:00Z",
  revised: "2027-01-17T10:00:00Z",
} as const;

/**
 * The bundled samples attached to each material version. The proposal carries across the
 * revision as the same file; the budget is replaced. A seeded copy gives each file an ID of its
 * own, so no ID lives in this static data.
 */
export const exampleWorkshopPdfSamples = {
  original: ["proposal", "budget"],
  revised: ["proposal", "revised-budget"],
} as const satisfies Record<string, readonly PdfSample[]>;

export const exampleWorkshopSaturdays = {
  id: exampleApplications.workshopSaturdays,
  title: "Workshop Saturdays",
  version: 2,
  requested: fromMinorUnits(2200000n),
  summary:
    "12 group repair workshops, with 27 expressions of interest. The request rose from €18,000 to €22,000 after losing the free venue.",
  submission: {
    version: 2,
    organization: "Saturday Repair Collective",
    contact: "Maya Thompson",
    submittedOn: "2027-01-17",
    projectPeriod: "April–September 2027",
    answers: [
      {
        questionId: "5ad15526-e641-4b78-8d69-a37261a2a3f9",
        question: "Project overview",
        response:
          "Workshop Saturdays will run 12 fortnightly repair workshops for local adults who would like to learn practical skills and meet people in their neighbourhood. Participants will bring small household items or work on shared projects, with facilitators supporting safe repairs. Each session will include time for a tea break and conversation; the social element is as important to us as finishing a repair.",
      },
      {
        questionId: "3f540e1d-ce19-4e97-aa88-9db6bbc4a476",
        question: "Community need and participation",
        response:
          "We have received 27 expressions of interest through local community groups and conversations with residents. These are expressions of interest rather than confirmed bookings. We will contact everyone before the first workshop and offer places to adults who do not already take part in a regular group. No repair experience or personal tools will be required.",
      },
      {
        questionId: "bdd30bbe-a64c-421e-b2e3-6697862099b0",
        question: "Delivery plan",
        response:
          "We plan to hold the workshops between April and September, supported by paid facilitators and a project coordinator. The coordinator will manage bookings, accessibility needs and materials. We will track attendance and returning participants, and ask participants whether they have made connections they want to maintain outside the workshops.",
      },
      {
        questionId: "282b068c-b066-4bbb-926c-4da54b0b1494",
        question: "Revised venue and funding request",
        response:
          "The free venue is no longer available. Hiring the replacement venue would cost €4,000, bringing our request from €18,000 to €22,000. The replacement venue has not yet been booked. The number of workshops and planned activities are unchanged; we will confirm the venue and session dates before opening bookings.",
      },
      {
        questionId: "7077db30-88dd-4b86-b728-8f88bbab0d87",
        question: "Submitted budget breakdown (EUR)",
        response:
          "Workshop facilitators (12 sessions): €9000.00\nProject coordination: €4500.00\nTools, materials and safety equipment: €2500.00\nOutreach and participant support: €2000.00\nReplacement venue hire: €4000.00",
      },
    ],
  },
  evidence: [
    {
      version: 2,
      passage:
        "The free venue is no longer available. Hiring the replacement venue would cost €4,000, bringing our request to €22,000. The activities are unchanged. The replacement venue has not yet been booked.",
    },
  ],
  managerRecommendation: {
    position: "Defer",
    allocation: fromMinorUnits(0n),
    reasoning:
      "Wait for an updated budget assessment, the outstanding review, and venue confirmation. The remaining budget cannot cover the revised request in full.",
    recorded: {
      date: "2027-01-18",
      applicationVersion: 2,
    },
    author: {
      name: "Dana Reed",
    },
  },
  attention: ["Updated budget needs review", "Replacement venue not confirmed"],
  intakeStatus: "ready",
  contactId: "53385b64-18cc-543c-92f2-c2c78d838b8c",
  reviews: {
    revision: 0,
    requests: [
      {
        id: "255de745-9c4e-591b-ae11-5311a190b920",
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
        id: "e1295cba-8055-513f-9b9b-a296542e0008",
        contactId: "fcb9c38a-72df-5845-bfb7-2060022f1beb",
        reviewer: "Jules Patel",
        applicationVersion: 2,
        criteriaVersion: 2,
        criteria: criteria,
        status: "outstanding",
        recorder: null,
        closedBy: null,
      },
    ],
    assessments: [
      {
        id: "b2012523-df21-5aee-a117-69b4267e90f8",
        contactId: "35a69acf-adc5-5755-bc82-64726ae3e83c",
        reviewer: "Sam Morgan",
        requestId: "255de745-9c4e-591b-ae11-5311a190b920",
        previousId: null,
        versions: [
          {
            content: {
              applicationVersion: 1,
              criteriaVersion: 2,
              date: "2027-01-14",
              position: "Fund",
              amount: encodeMoney(fromMinorUnits(1800000n)),
              reasoning:
                "The activities fit the round and there is initial interest. The free venue makes the budget credible.",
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
