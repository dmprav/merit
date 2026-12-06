import type { Database } from "@merit/db";
import type { Actor } from "@merit/identity";
import { readRoundEndedBy } from "@merit/rounds/readers";
import type { RoundClosureWork } from "@merit/rounds/server/grant-work";

import { roundClosureInput, type RoundClosureService } from "../../api/round-closure";
import { readClosureFacts, visibleClosureRound } from "../persistence/round-closure";
import { grantRead } from "./read";

/** The closure facts, with who ended the round from its `round.ended` event once it has ended. */
const readClosure = async (
  db: Database,
  round: { id: string; organizationId: string; revision: number; endedAt: Date | null },
) => {
  const facts = await readClosureFacts(db, round);
  const endedBy = round.endedAt ? await readRoundEndedBy(db, round.organizationId, round.id) : null;
  return { ...facts, summary: { ...facts.summary, endedBy } };
};

export const readLockedRoundClosureFacts: RoundClosureWork["readFacts"] = (
  { tx, organizationId, roundId },
  { revision, endedAt },
) => readClosure(tx, { id: roundId, organizationId, revision, endedAt });

export const readRoundClosure = (
  db: Database,
  actor: Actor,
  input: Parameters<RoundClosureService["readRoundClosure"]>[1],
) =>
  grantRead(db, actor, input, roundClosureInput, async (tx, request) => {
    const round = await visibleClosureRound(tx, actor.userId, request);
    if (!round) {
      return { status: "not_found" } as const;
    }
    const { summary } = await readClosure(tx, round);
    return { status: "ok", summary } as const;
  });
