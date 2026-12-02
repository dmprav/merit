import { z } from "zod";

import { formatGrantAmount, roundHistorySummarySchema } from "@merit/grantmaking/api";

const displayedAmount = z.string().nullable();
export const roundHistoryToolEntrySchema = roundHistorySummarySchema.extend({
  budgetChange: roundHistorySummarySchema.shape.budgetChange
    .unwrap()
    .extend({
      beforeDisplay: displayedAmount,
      afterDisplay: displayedAmount,
    })
    .nullable(),
});

export const presentRoundHistoryEntry = (entry: z.output<typeof roundHistorySummarySchema>) => ({
  ...entry,
  budgetChange: entry.budgetChange && {
    ...entry.budgetChange,
    beforeDisplay: formatGrantAmount(entry.budgetChange.before),
    afterDisplay: formatGrantAmount(entry.budgetChange.after),
  },
});
