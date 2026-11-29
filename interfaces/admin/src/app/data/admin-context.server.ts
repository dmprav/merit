import { withActor } from "@merit/auth/request";
import type { OrganizationService } from "@merit/organizations/api";

import type { AdminRequestContext } from "../context";

export const loadAdminContext = ({
  currentIdentity,
  organizations,
}: Pick<AdminRequestContext, "currentIdentity"> & {
  organizations: Pick<OrganizationService, "canAdminister" | "workspaces">;
}) =>
  withActor(currentIdentity, async (actor) => {
    const canAdminister = await organizations.canAdminister(actor);
    const workspaces = await organizations.workspaces(actor).catch(() => {
      console.error("Administration workspace discovery failed.");
      return null;
    });

    return {
      status: "ok" as const,
      canAdminister,
      draftScope: actor.userId,
      workspaces: workspaces?.value ?? [],
    };
  });
