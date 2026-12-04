import type { z } from "zod";

import type { Database } from "@merit/db";
import type { Actor } from "@merit/identity";
import { readRoundBudgetHistory } from "@merit/rounds/readers";

import { applicationAuditInput, roundBudgetHistoryInput } from "../../api/queries/reading";
import { readApplicationIdentity, readRoundIdentity } from "../persistence/queries/reading";
import { readApplicationHistory } from "./history-records";
import { grantRead } from "./read";

export const applicationAuditHistory = (
  db: Database,
  actor: Actor,
  input: z.input<typeof applicationAuditInput>,
) =>
  grantRead(db, actor, input, applicationAuditInput, async (tx, request) => {
    const application = await readApplicationIdentity(tx, actor.userId, request);
    if (!application) {
      return { status: "not_found" } as const;
    }
    return {
      status: "ok",
      ...(await readApplicationHistory(
        tx,
        application.organizationId,
        request.applicationId,
        request,
      )),
    } as const;
  });

export const roundBudgetHistory = (
  db: Database,
  actor: Actor,
  input: z.input<typeof roundBudgetHistoryInput>,
) =>
  grantRead(db, actor, input, roundBudgetHistoryInput, async (tx, request) => {
    const round = await readRoundIdentity(tx, actor.userId, request);
    if (!round) {
      return { status: "not_found" } as const;
    }
    return {
      status: "ok",
      ...(await readRoundBudgetHistory(tx, round.organizationId, request.roundId, request)),
    } as const;
  });
