import { withActor } from "@merit/auth/request";
import { reportError } from "@merit/telemetry/errors";

import type { AdminRequestContext } from "../context";

export const loadAdminContext = ({
  currentIdentity,
  operatorOrganizations,
  workspaceDiscovery,
}: Pick<AdminRequestContext, "currentIdentity" | "workspaceDiscovery"> & {
  operatorOrganizations: Pick<AdminRequestContext["operatorOrganizations"], "canAdminister">;
}) =>
  withActor(currentIdentity, async (actor) => {
    const canAdminister = await operatorOrganizations.canAdminister(actor);
    const workspaces = await workspaceDiscovery.workspaces(actor).catch((error: unknown) => {
      reportError(error, { surface: "admin", operation: "admin.discoverWorkspaces" });
      return null;
    });

    return {
      status: "ok" as const,
      canAdminister,
      draftScope: actor.userId,
      workspaces: workspaces?.value ?? [],
    };
  });
