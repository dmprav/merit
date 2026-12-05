import type { TeamService, Workspace, WorkspaceDiscoveryService } from "@merit/organizations/api";

export type WorkspaceOperations = Pick<WorkspaceDiscoveryService, "workspacesPage"> &
  Pick<TeamService, "membersPage"> & {
    workspaceHomeUrl: (
      workspace: Pick<Workspace, "slug" | "canWorkOnGrants" | "canViewTeam">,
    ) => string;
  };
