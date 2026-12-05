import { eq } from "drizzle-orm";

import { applicationCases } from "@merit/applications/schema";
import type { Database } from "@merit/db";
import { authorizedWorkspaces } from "@merit/organizations/scope";

export const authorizedApplicationCaseScope = (
  db: Database,
  actor: string,
  input: { workspaceSlug: string; applicationId: string },
) => {
  const workspace = authorizedWorkspaces(db, actor, "work_on_grants", input.workspaceSlug);
  return {
    workspace,
    workspaceJoin: eq(workspace.id, applicationCases.organizationId),
    applicationMatch: eq(applicationCases.id, input.applicationId),
  };
};
