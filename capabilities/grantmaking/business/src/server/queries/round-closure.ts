import type { Actor } from "@merit/auth";
import type { Database } from "@merit/db";

import { roundClosureInput, type RoundClosureService } from "../../api/round-closure";
import { readClosureFacts, visibleClosureRound } from "../persistence/round-closure";
import { grantRead } from "./read";

export { readClosureFacts };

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
