import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";

import { webTranslator } from "../../../../app/messages";
import { WorkspaceStatusPage } from "../../../../app/workspace-status-page";
import { resourceRef } from "../../../../features/grantmaking/contracts/resource-url";
import { roundsOptions } from "../../../../features/grantmaking/data/queries";
import { useWorkspaceRoundsData } from "../../../../features/grantmaking/data/workspace-data";
import { FundingRoundsScreen } from "../../../../features/grantmaking/funding-round-screens";
import { workspaceOptions } from "../../../../features/workspace/data/queries";
import { RoutedLink } from "../../../../shared/routed-link";
import { redirectWithoutGrantAccess } from "../../../../shared/workspace-location";

const Workspace = () => {
  const { workspaceSlug } = Route.useParams();
  const { data: result } = useSuspenseQuery(workspaceOptions(workspaceSlug));
  if (result.status !== "ok") {
    return <WorkspaceStatusPage resource="rounds" status={result.status} />;
  }
  return <WorkspaceRounds workspace={result.workspace} />;
};

const WorkspaceRounds = ({
  workspace,
}: {
  workspace: { slug: string; name: string; canWorkOnGrants: boolean };
}) => {
  const result = useWorkspaceRoundsData(workspace.slug, workspace.name);
  if (result.status !== "ok") {
    return <WorkspaceStatusPage resource="rounds" status={result.status} />;
  }

  return (
    <FundingRoundsScreen
      data={result.data}
      renderRoundLink={(round) => (
        <Link
          to="/app/$workspaceSlug/rounds/$roundRef"
          params={{
            workspaceSlug: round.workspaceSlug,
            roundRef: resourceRef(round.title, round.publicId),
          }}
        >
          {round.title}
        </Link>
      )}
      renderApplicationsLink={(round, children) => (
        <RoutedLink
          variant="standalone"
          to="/app/$workspaceSlug/rounds/$roundRef"
          params={{
            workspaceSlug: round.workspaceSlug,
            roundRef: resourceRef(round.title, round.publicId),
          }}
          search={{ section: "applications" }}
        >
          {children}
        </RoutedLink>
      )}
    />
  );
};

export const Route = createFileRoute("/_product/app/$workspaceSlug/rounds/")({
  loader: async ({ params, context }) => {
    const workspace = await context.queryClient.fetchQuery(workspaceOptions(params.workspaceSlug));
    redirectWithoutGrantAccess(workspace.status === "ok" ? workspace.workspace : undefined);
    await context.queryClient.fetchQuery(roundsOptions(params.workspaceSlug));
  },
  staleTime: 0,
  gcTime: 0,
  headers: () => ({ "Cache-Control": "private, no-store" }),
  head: ({ match: { context } }) => {
    const t = webTranslator(context.locale);
    return { meta: [{ title: t("common:pageTitle", { title: t("navigation.rounds") }) }] };
  },
  component: Workspace,
  pendingComponent: () => <WorkspaceStatusPage resource="rounds" status="loading" />,
  errorComponent: () => <WorkspaceStatusPage resource="rounds" status="unavailable" />,
});
