import type { z } from "zod";

import { confirmDecisionConditionsInput } from "@merit/decisions/api";
import type { Actor } from "@merit/identity";
import { endRoundInput, roundClosureInput } from "@merit/rounds/api";
import type { RoundClosureSummary } from "@merit/rounds/domain";

export { confirmDecisionConditionsInput, endRoundInput, roundClosureInput };
export { roundClosureSummarySchema, type RoundClosureSummary } from "@merit/rounds/domain";

export interface RoundClosureService {
  readRoundClosure: (
    actor: Actor,
    input: z.infer<typeof roundClosureInput>,
  ) => Promise<{ status: "ok"; summary: RoundClosureSummary } | { status: "not_found" }>;
  endRound: (
    actor: Actor,
    input: z.infer<typeof endRoundInput>,
  ) => Promise<{ status: "ok" | "conflict" | "ended" | "not_found" | "unresolved" }>;
  confirmDecisionConditions: (
    actor: Actor,
    input: z.infer<typeof confirmDecisionConditionsInput>,
  ) => Promise<{ status: "ok" | "conflict" | "not_found" | "invalid" }>;
}
