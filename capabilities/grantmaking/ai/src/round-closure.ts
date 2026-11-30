import { z } from "zod";

import { defineActorTool } from "@merit/ai";
import type { Actor } from "@merit/auth";
import {
  applicationReadInput,
  confirmDecisionConditionsInput,
  endRoundInput,
  roundClosureSummarySchema,
  roundReadInput,
} from "@merit/grantmaking/api";

import type { GrantmakingOperations } from "./operations";

const saved = z.object({ status: z.literal("ok") });

export const createRoundClosureTools = (actor: Actor, operations: GrantmakingOperations) => [
  defineActorTool(
    actor,
    "get_funding_round_closure",
    {
      description:
        "Read the current end-of-round summary, including unsettled applications, the committed amount, and the number of outstanding reviews that ending the round will close. Use the returned token when confirming this summary.",
      inputSchema: roundReadInput,
      outputSchema: saved.extend({ summary: roundClosureSummarySchema }),
      errorSchema: z.object({ status: z.literal("not_found") }),
    },
    ({ workspaceSlug, roundId }) =>
      operations.readRoundClosure(actor, { workspaceSlug, publicId: roundId }),
  ),
  defineActorTool(
    actor,
    "end_funding_round",
    {
      description:
        "Permanently end a funding round after reviewing get_funding_round_closure. This freezes the round and its applications, closes every outstanding review request, and preserves recorded work. Every participating application must have a settled outcome. On conflict, read and confirm the new summary.",
      inputSchema: roundReadInput.extend({ expectedToken: endRoundInput.shape.expectedToken }),
      outputSchema: saved,
      errorSchema: z.object({ status: z.enum(["not_found", "conflict", "unresolved", "ended"]) }),
    },
    ({ workspaceSlug, roundId, expectedToken }) =>
      operations.endRound(actor, { workspaceSlug, publicId: roundId, expectedToken }),
  ),
  defineActorTool(
    actor,
    "confirm_decision_conditions",
    {
      description:
        "Record that all conditions on the current Fund with conditions decision were met. Use its decisionRevision from get_application. The original award and its conditions stay in the record.",
      inputSchema: applicationReadInput.extend({
        expectedDecisionRevision: confirmDecisionConditionsInput.shape.expectedRevision,
      }),
      outputSchema: saved,
      errorSchema: z.object({ status: z.enum(["not_found", "conflict", "invalid"]) }),
    },
    ({ workspaceSlug, applicationId, expectedDecisionRevision }) =>
      operations.confirmDecisionConditions(actor, {
        workspaceSlug,
        publicId: applicationId,
        expectedRevision: expectedDecisionRevision,
      }),
  ),
];
