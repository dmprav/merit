import type { Actor } from "@merit/identity";
import type { Money } from "@merit/money";

import type { RoundClosureSummary } from "../domain/closure";
import type { LockedFundingRound } from "./persistence/commands/locks";

export type RoundApplications = (locked: LockedFundingRound) => Promise<boolean>;

/** Funding committed to the round's non-withdrawn applications. */
export type RoundCommitments = (locked: LockedFundingRound) => Promise<Money>;

export type RoundClosureWork = {
  readFacts: (
    locked: LockedFundingRound<"update">,
    round: { revision: number; endedAt: Date | null },
  ) => Promise<{ summary: RoundClosureSummary; casesWithOutstandingReviews: string[] }>;
  closeReviews: (
    locked: LockedFundingRound<"update">,
    caseIds: readonly string[],
    recorder: { actor: Actor; name: string },
  ) => Promise<void>;
};
