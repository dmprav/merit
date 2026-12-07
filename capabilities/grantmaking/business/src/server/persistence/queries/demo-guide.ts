import { and, eq, inArray, sql } from "drizzle-orm";

import { applicationCases } from "@merit/applications/schema";
import type { Database } from "@merit/db";
import { authorizedWorkspaces } from "@merit/organizations/scope";
import { fundingRounds } from "@merit/rounds/schema";

/**
 * Which of the guided demo's candidate records still exist in a workspace the actor works on, with
 * the guide's round and its meeting date. Primary-key lookups bounded by the authored catalogue.
 */
export const readDemoGuideRecords = async (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; roundId: string; roundIds: string[]; applicationIds: string[] },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  const [row] = await db
    .select({
      roundId: fundingRounds.id,
      meetingDate: fundingRounds.meetingDate,
      roundIds: sql<
        string[]
      >`array(select ${fundingRounds.id} from ${fundingRounds} where ${fundingRounds.organizationId} = ${workspace.id} and ${inArray(fundingRounds.id, input.roundIds)})`,
      applicationIds: sql<
        string[]
      >`array(select ${applicationCases.id} from ${applicationCases} where ${applicationCases.organizationId} = ${workspace.id} and ${inArray(applicationCases.id, input.applicationIds)})`,
    })
    .from(workspace)
    .leftJoin(
      fundingRounds,
      and(eq(fundingRounds.organizationId, workspace.id), eq(fundingRounds.id, input.roundId)),
    );
  return row;
};
