import type { MoneyData } from "@merit/money";
import type { readAssessmentRecord } from "@merit/reviews/scope";

import { formatGrantAmount } from "../../../domain/encoding";

export const withRequestedDisplay = <T extends { requested: MoneyData | null }>(record: T) => ({
  ...record,
  requestedDisplay: formatGrantAmount(record.requested),
});

export const withAssessmentAmounts = (
  assessment: NonNullable<Awaited<ReturnType<typeof readAssessmentRecord>>>,
) => ({
  ...assessment,
  versions: assessment.versions.map((version) => ({
    ...version,
    proposedAmountDisplay: formatGrantAmount(version.content.amount),
  })),
});
