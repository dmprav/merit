import { commitmentOf } from "@merit/decisions/domain";
import { fromMinorUnits, sum } from "@merit/money";

import { fundingRoundOverviewSchema } from "../../domain/model";
import { criteriaVersion1 } from "../example-criteria";
import { currentExampleDecision, exampleRound } from "../example-data";
import type { ExampleDecisionHistory } from "../example-decision-history";
import { endedExampleApplications } from "../example-labels";
import {
  exampleFilmNights,
  exampleSharedAllotment,
  exampleWalkingFootball,
} from "./example-ended-applications";

export const exampleEndedBudget = fromMinorUnits(4000000n);

/**
 * Last year's round, which Dana Reed ran and ended. The committee met seven months before this
 * year's meeting, under the first version of this year's criteria; every date falls before this
 * year's round was prepared.
 */
export const exampleEndedRound = fundingRoundOverviewSchema.parse({
  id: "local-connections-2026",
  title: "Local Connections 2026",
  foundation: exampleRound.foundation,
  purpose: exampleRound.purpose,
  manager: "Dana Reed",
  currency: "EUR",
  budget: exampleEndedBudget,
  meetingDate: "2026-06-24",
  snapshotDate: "2026-07-08",
  decisionStatus: "Decisions recorded",
  criteria: criteriaVersion1,
  applications: [exampleWalkingFootball, exampleFilmNights, exampleSharedAllotment],
  criteriaVersion: 1,
  criteriaHistory: [{ version: 1, criteria: criteriaVersion1 }],
});

const committee = "Funding committee";
const recorder = { name: "Dana Reed" };

/**
 * The committee's decisions at its meeting, and the deferral it lifted ten days later when the
 * signed lease arrived. Together they commit €26,000 of the €40,000 budget.
 */
export const exampleEndedDecisionHistory: ExampleDecisionHistory = {
  [endedExampleApplications.walkingFootball]: [
    {
      outcome: "Fund with conditions",
      amount: fromMinorUnits(1400000n),
      conditions: "Confirm the autumn pitch booking with the leisure centre.",
      reason: "The committee funded the full request; the sessions depend on the autumn pitch.",
      decidedBy: committee,
      decisionDate: "2026-06-24",
      recorder,
      applicationVersion: 1,
    },
  ],
  [endedExampleApplications.filmNights]: [
    {
      outcome: "Decline",
      amount: fromMinorUnits(0n),
      conditions: "",
      reason:
        "The screenings mainly serve the society's members, and the plan did not show how it would reach people who find it hard to take part.",
      decidedBy: committee,
      decisionDate: "2026-06-24",
      recorder,
      applicationVersion: 1,
    },
  ],
  [endedExampleApplications.sharedAllotment]: [
    {
      outcome: "Defer",
      amount: fromMinorUnits(0n),
      conditions: "",
      reason: "The committee will decide once the council signs the plot lease.",
      decidedBy: committee,
      decisionDate: "2026-06-24",
      recorder,
      applicationVersion: 1,
    },
    {
      outcome: "Fund",
      amount: fromMinorUnits(1200000n),
      conditions: "",
      reason: "The council signed the plot lease, so the committee funded the full request.",
      decidedBy: committee,
      decisionDate: "2026-07-04",
      recorder,
      changeExplanation: "The signed plot lease arrived, which the deferral was waiting for.",
    },
  ],
};

/** When Dana Reed confirmed Walking Football's pitch booking, before the round ended. */
export const exampleEndedConditionsConfirmed = {
  applicationId: endedExampleApplications.walkingFootball,
  confirmedAt: "2026-07-01T10:00:00Z",
};

/** When Dana Reed ended the round, two weeks after the committee met. */
export const exampleEndedRoundEndedAt = "2026-07-08T15:00:00Z";

/** What the ended round committed: the current decision of each application. */
export const exampleEndedCommitted = sum(
  Object.keys(exampleEndedDecisionHistory).map((id) =>
    commitmentOf(currentExampleDecision(id, exampleEndedDecisionHistory)),
  ),
);
