import { withActor } from "@merit/auth/request";
import type { OrganizationService } from "@merit/organizations/api";
import { reportError } from "@merit/telemetry/errors";

import type { AdminRequestContext } from "../../../../app/context";

type Services<K extends keyof OrganizationService> = Pick<
  AdminRequestContext,
  "currentIdentity"
> & {
  organizations: Pick<OrganizationService, K>;
};

export const loadOrganizations = (context: Services<"list">) =>
  withActor(context.currentIdentity, (actor) => context.organizations.list(actor));

export const loadOrganization = (
  context: Services<"read" | "workspaces">,
  data: Parameters<OrganizationService["read"]>[1],
) =>
  withActor(context.currentIdentity, async (actor) => {
    const organizations = context.organizations;
    const result = await organizations.read(actor, data);
    if (result.status !== "ok") {
      return result;
    }

    const workspaces = await organizations.workspaces(actor).catch((error: unknown) => {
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
