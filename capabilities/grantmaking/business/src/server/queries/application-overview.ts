import type { Database } from "@merit/db";
import type { Actor } from "@merit/identity";

import {
  workspaceApplicationsInput,
  workspaceApplicationsPageSize,
  applicationOverviewSchema,
  type WorkspaceApplicationsInput,
} from "../../api/queries/application-overview";
import { readApplicationOverviews } from "../persistence/queries/application-overview";
import { grantRead } from "./read";

export const listWorkspaceApplications = (
  db: Database,
  actor: Actor,
  input: WorkspaceApplicationsInput,
) =>
  grantRead(db, actor, input, workspaceApplicationsInput, async (tx, request) => {
    const page = await readApplicationOverviews(
      tx,
      actor.userId,
      request,
      workspaceApplicationsPageSize,
    );
    if (!page) {
      return { status: "not_found" } as const;
    }
    if (!page.allowed) {
      return { status: "forbidden" } as const;
    }
    return {
      status: "ok",
      total: page.total,
      matching: page.matching,
      offset: page.offset,
      applications: page.applications.map((row) => applicationOverviewSchema.parse(row)),
    } as const;
  });
