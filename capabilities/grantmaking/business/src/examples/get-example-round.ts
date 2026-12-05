import { commitmentOf } from "@merit/decisions/domain";
import { sum } from "@merit/money";

import { roundView } from "../api/queries/round-view";
import { fundingRoundOverviewSchema } from "../domain/model";
import {
  exampleDayOffset,
  exampleYearOffset,
  shiftCalendarDates,
  shiftYears,
} from "./dated-example";
import { exampleDecisions, exampleProjectsStart, exampleRound } from "./example-data";

/** The example dated relative to `seededAt`, with its title and project periods in the funded year. */
const seededExampleRound = (seededAt: Date) => {
  const dated = fundingRoundOverviewSchema.parse(
    shiftCalendarDates(exampleRound, exampleDayOffset(exampleRound.snapshotDate, seededAt)),
  );
  const years = dated.meetingDate ? exampleYearOffset(exampleProjectsStart, dated.meetingDate) : 0;
  return {
    ...dated,
    title: shiftYears(dated.title, years),
    applications: dated.applications.map((application) =>
      application.submission?.projectPeriod === undefined
        ? application
        : {
            ...application,
            submission: {
              ...application.submission,
              projectPeriod: shiftYears(application.submission.projectPeriod, years),
            },
          },
    ),
  };
};

/** The authored example, or with `seededAt` its copy dated relative to that moment. */
export const getExampleRound = (seededAt?: Date) => {
  const committed = sum(Object.values(exampleDecisions).map((decision) => commitmentOf(decision)));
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
