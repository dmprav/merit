import { queryOptions } from "@tanstack/react-query";

import { workspaceSlugSchema } from "@merit/organizations/api";
import { available, privateKey } from "@merit/query";

import { readWorkspaces, readInvitation } from "./server/organization.functions";
import { readWorkspace } from "./server/workspace.functions";

export const workspacesOptions = () =>
  queryOptions({
    queryKey: [...privateKey, "workspaces"],
    queryFn: ({ signal }) => readWorkspaces({ signal }),
  });

export const workspaceOptions = (slug: string) =>
  queryOptions({
    queryKey: [...privateKey, "workspace", slug, "access"],
    queryFn: async ({ signal }) =>
      // A slug that can never validate is not a retryable failure; answer it without the server call.
      workspaceSlugSchema.safeParse(slug).success
        ? available(await readWorkspace({ signal, data: slug }))
        : available({ status: "workspace_not_found" as const }),
  });

export const invitationOptions = (token: string, fingerprint: string) =>
  queryOptions({
    queryKey: [...privateKey, "invitation", fingerprint],
    queryFn: async ({ signal }) => available(await readInvitation({ signal, data: { token } })),
  });
