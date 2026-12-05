import { commitmentOf } from "@merit/decisions/domain";
import { sum } from "@merit/money";

import { roundView } from "../api/queries/round-view";
import { fundingRoundOverviewSchema } from "../domain/model";
import { exampleDayOffset, shiftCalendarDates } from "./dated-example";
import { exampleDecisions, exampleRound } from "./example-data";

/** The authored example, or with `seededAt` its copy dated relative to that moment. */
export const getExampleRound = (seededAt?: Date) => {
  const committed = sum(Object.values(exampleDecisions).map((decision) => commitmentOf(decision)));
  const authored = seededAt
    ? fundingRoundOverviewSchema.parse(
        shiftCalendarDates(exampleRound, exampleDayOffset(exampleRound.snapshotDate, seededAt)),
      )
    : fundingRoundOverviewSchema.parse(exampleRound);
  const round = roundView(authored, committed);
  if (round.budget === null || round.meetingDate === null || round.totals.remaining === null) {
    throw new Error("The example round must have a budget and committee date");
  }

  return {
    ...round,
    budget: round.budget,
    meetingDate: round.meetingDate,
    totals: { ...round.totals, remaining: round.totals.remaining },
    isExample: true,
  };
};
