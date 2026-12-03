import { eq, sql } from "drizzle-orm";

import { applicationCases } from "@merit/applications/schema";
import type { Database, Transaction } from "@merit/db";
import { authorizedWorkspaces } from "@merit/organizations/scope";

import type { AiReviewRunWork } from "../../../domain/ai-review/ai-review";

/** The workspace of an application, only when the actor works on grants there. */
export const readAiReviewWorkspace = async (
  db: Transaction,
  userId: string,
  workspaceSlug: string,
  caseId: string,
) => {
  const workspace = authorizedWorkspaces(db, userId, "work_on_grants", workspaceSlug);
  const [row] = await db
    .select({ organizationId: workspace.id })
    .from(applicationCases)
    .innerJoin(workspace, eq(workspace.id, applicationCases.organizationId))
    .where(eq(applicationCases.id, caseId));
  return row;
};

export const listPendingAiReviewRuns = async (db: Database, after?: AiReviewRunWork, limit = 100) =>
  (
    await db.execute<AiReviewRunWork>(
      sql`select * from merit_pending_ai_review_runs(${after?.organizationId ?? null},${after?.runId ?? null},${limit})`,
    )
  ).rows;
