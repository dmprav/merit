import type { Actor } from "@merit/auth";
import type { DatabaseRunner } from "@merit/db";
import { readWorkspace } from "@merit/organizations/transactions";

import {
  aiReviewRunLookupSchema,
  type AiReviewRunLookup,
  type AiReviewOperationResult,
} from "../../api/commands/ai-reviews";
import { findRun, readRunResult } from "../persistence/ai-review-runs";
import { readAiReviewWorkspace } from "../persistence/queries/ai-reviews";

export { listPendingAiReviewRuns } from "../persistence/queries/ai-reviews";

const missing = { status: "not_found" } as const;

export const getAiReviewRun = async (
  database: DatabaseRunner,
  actor: Actor,
  input: AiReviewRunLookup,
): Promise<AiReviewOperationResult> => {
  const parsed = aiReviewRunLookupSchema.safeParse(input);
  if (!parsed.success) {
    return missing;
  }
  const request = parsed.data;
  return database((db) =>
    readWorkspace(db, actor.userId, request.workspaceSlug, async (tx) => {
      const workspace = await readAiReviewWorkspace(
        tx,
        actor.userId,
        request.workspaceSlug,
        request.publicId,
      );
      if (!workspace) {
        return missing;
      }
      const run = await findRun(tx, {
        organizationId: workspace.organizationId,
        runId: request.runId,
      });
      return readRunResult(tx, workspace.organizationId, request, run);
    }),
  );
};
