import type { Actor } from "@merit/auth";
import type { Transaction } from "@merit/db";
import type { Money } from "@merit/money";

import type { RoundClosureSummary } from "../domain/closure";
import type { LockedFundingRound } from "./persistence/commands/locks";

export type RoundApplications = (locked: LockedFundingRound) => Promise<boolean>;

/** Funding committed to the round's non-withdrawn applications. */
export type RoundCommitments = (locked: LockedFundingRound) => Promise<Money>;

export type RoundClosureWork = {
  readFacts: (
    tx: Transaction,
    round: { id: string; organizationId: string; revision: number; endedAt: Date | null },
  ) => Promise<{ summary: RoundClosureSummary; casesWithOutstandingReviews: string[] }>;
  closeReviews: (
    locked: { tx: Transaction; caseId: string },
    recorder: { actor: Actor; name: string },
    cause: "round_ended",
  ) => Promise<void>;
};
