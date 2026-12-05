import { withActor } from "@merit/auth/request";
import type { OperatorOrganizationService } from "@merit/organizations/api";
import { reportError } from "@merit/telemetry/errors";

import type { AdminRequestContext } from "../../../../app/context";

type Services<K extends keyof OperatorOrganizationService> = Pick<
  AdminRequestContext,
  "currentIdentity"
> & {
  operatorOrganizations: Pick<OperatorOrganizationService, K>;
};

export const loadOrganizations = (context: Services<"list">) =>
  withActor(context.currentIdentity, (actor) => context.operatorOrganizations.list(actor));

export const loadOrganization = (
  context: Services<"read"> & Pick<AdminRequestContext, "workspaceDiscovery">,
  data: Parameters<OperatorOrganizationService["read"]>[1],
) =>
  withActor(context.currentIdentity, async (actor) => {
    const result = await context.operatorOrganizations.read(actor, data);
    if (result.status !== "ok") {
      return result;
    }

    const workspaces = await context.workspaceDiscovery
      .workspaces(actor)
      .catch((error: unknown) => {
        reportError(error, { surface: "admin", operation: "organization.discoverWorkspaces" });
        return null;
      });

    return {
      status: "ok" as const,
      value: {
        ...result.value,
        canOpenWorkspace:
          workspaces?.status === "ok" &&
          workspaces.value.some((workspace) => workspace.id === result.value.id),
      },
    };
  });
