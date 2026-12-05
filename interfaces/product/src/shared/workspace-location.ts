import { redirect } from "@tanstack/react-router";

export const workspaceHomeLocation = (workspace: {
  slug: string;
  canWorkOnGrants: boolean;
  canViewTeam: boolean;
}) => ({
  to: workspace.canWorkOnGrants
    ? ("/app/$workspaceSlug/rounds" as const)
    : workspace.canViewTeam
      ? ("/app/$workspaceSlug/settings/members" as const)
      : ("/app/$workspaceSlug/work" as const),
  params: { workspaceSlug: workspace.slug },
});

export const redirectWithoutGrantAccess = (
  workspace: Parameters<typeof workspaceHomeLocation>[0] | undefined,
) => {
  if (workspace && !workspace.canWorkOnGrants) {
    throw redirect({
      ...workspaceHomeLocation(workspace),
      replace: true,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
};
