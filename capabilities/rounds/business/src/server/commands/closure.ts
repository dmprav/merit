import type { Actor } from "@merit/auth";
import type { Database } from "@merit/db";
import { lockWorkspaceRow, lockGrantActor } from "@merit/organizations/locks";
import { writeWorkspace } from "@merit/organizations/transactions";

import { endRoundInput, type EndRoundRequest } from "../../api/commands/closure";
import type { RoundClosureWork } from "../grant-work";
import { readRoundForClosure, recordRoundClosure } from "../persistence/commands/closure";
import { lockFundingRound } from "../persistence/commands/locks";

export const endRound = async (
  db: Database,
  actor: Actor,
  input: EndRoundRequest,
  work: RoundClosureWork,
) => {
  const parsed = endRoundInput.safeParse(input);
  if (!parsed.success) {
    return { status: "not_found" } as const;
  }
  const request = parsed.data;
  return writeWorkspace(db, actor.userId, request.workspaceSlug, async (tx) => {
    const workspace = await lockWorkspaceRow(
      tx,
      { slug: request.workspaceSlug, userId: actor.userId },
      "share",
    );
    const locked = workspace && (await lockFundingRound(workspace, request.publicId, "update"));
    const access = locked && (await lockGrantActor(locked, actor.userId));
    if (!access) {
      return { status: "not_found" } as const;
    }
    const round = await readRoundForClosure(tx, access.roundId);
    if (!round) {
      return { status: "not_found" } as const;
    }
    if (round.endedAt) {
      return { status: "ended" } as const;
    }
    const { summary, casesWithOutstandingReviews } = await work.readFacts(tx, round);
    if (summary.token !== request.expectedToken) {
      return { status: "conflict" } as const;
    }
    if (summary.unresolved.length) {
      return { status: "unresolved" } as const;
    }

    for (const caseId of casesWithOutstandingReviews) {
      await work.closeReviews(
        { tx, caseId },
        { actor, name: access.actor.name ?? access.actor.email ?? "" },
        "round_ended",
      );
    }
    const endedAt = new Date();
    await recordRoundClosure(tx, round, summary, actor, access.actor.name, endedAt);
    return { status: "ok" } as const;
  });
};
