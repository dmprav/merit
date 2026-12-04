import type { Database } from "@merit/db";
import type { Actor } from "@merit/identity";
import type { RoundClosureWork } from "@merit/rounds/server/grant-work";

import { roundClosureInput, type RoundClosureService } from "../../api/round-closure";
import { readClosureFacts, visibleClosureRound } from "../persistence/round-closure";
import { grantRead } from "./read";

export const readLockedRoundClosureFacts: RoundClosureWork["readFacts"] = (
  { tx, organizationId, roundId },
  { revision, endedAt },
) => readClosureFacts(tx, { id: roundId, organizationId, revision, endedAt });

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
    const { summary } = await readClosureFacts(tx, round);
    return { status: "ok", summary } as const;
  });
