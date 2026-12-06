import { commitmentOf } from "@merit/decisions/domain";
import { sum } from "@merit/money";

import { roundView } from "../api/queries/round-view";
import { fundingRoundOverviewSchema } from "../domain/model";
import {
  exampleDayOffset,
  exampleYearOffset,
  shiftCalendarDate,
  shiftCalendarDates,
  shiftProjectPeriod,
  shiftYears,
} from "./dated-example";
import {
  currentExampleDecision,
  exampleDecisionHistory,
  exampleMeetingDate,
  exampleProjectsStart,
  exampleRound,
} from "./example-data";

/** The example dated relative to `seededAt`, with its title and project periods in the funded year. */
const seededExampleRound = (seededAt: Date) => {
  const days = exampleDayOffset(exampleRound.snapshotDate, seededAt);
  const years = exampleYearOffset(
    exampleProjectsStart,
    shiftCalendarDate(exampleMeetingDate, days),
  );
  const dated = fundingRoundOverviewSchema.parse(shiftCalendarDates(exampleRound, days));
  return {
    ...dated,
    title: shiftYears(dated.title, years),
    applications: dated.applications.map((application) => shiftProjectPeriod(application, years)),
  };
};

/** The authored example, or with `seededAt` its copy dated relative to that moment. */
export const getExampleRound = (seededAt?: Date) => {
  const committed = sum(
    Object.keys(exampleDecisionHistory).map((id) => commitmentOf(currentExampleDecision(id))),
  );
  const authored = fundingRoundOverviewSchema.parse(
    seededAt ? seededExampleRound(seededAt) : exampleRound,
  );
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
