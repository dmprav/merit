import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";

import { webTranslator } from "../../../../app/messages";
import { WorkspaceStatusPage } from "../../../../app/workspace-status-page";
import { publicIdFromRef } from "../../../../features/grantmaking/contracts/resource-url";
import { useWorkspaceRoundData } from "../../../../features/grantmaking/data/workspace-data";
import { FundingRoundScreen } from "../../../../features/grantmaking/funding-round-screens";
import {
  loadPublicPage,
  workspaceRoundsLocation,
  applicationLocation,
} from "../../../../features/grantmaking/page-routing";

const RoundPage = () => {
  const params = Route.useParams();
  const result = useWorkspaceRoundData(
    params.workspaceSlug,
    publicIdFromRef(params.roundRef) ?? "",
  );
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  if (result.status !== "ok") {
    return <WorkspaceStatusPage resource="round" status={result.status} />;
  }

  const roundsLocation = workspaceRoundsLocation(params.workspaceSlug);

  return (
    <FundingRoundScreen
      data={result.data}
      roundsLocation={roundsLocation}
      section={search.section}
      onSectionChange={(section) => {
        void navigate({
          search: { section: section === "applications" ? "applications" : undefined },
          replace: true,
          resetScroll: false,
        });
      }}
      renderReviewLink={(application, children) => (
        <Link
          {...applicationLocation(result.workspaceSlug, application)}
          search={{ tab: "reviews" }}
        >
          {children}
        </Link>
      )}
      renderApplicationLink={(application) => (
        <Link {...applicationLocation(result.workspaceSlug, application)}>{application.title}</Link>
      )}
    />
  );
};

export const Route = createFileRoute("/_product/app/$workspaceSlug/rounds/$roundRef")({
  staticData: { restoreScrollByUrl: true },
  validateSearch: (search: Record<string, unknown>): { section?: "applications" } => ({
    section: search.section === "applications" ? "applications" : undefined,
  }),
  beforeLoad: ({ search }) => ({ canonicalSearch: search }),
  loader: async ({ params, context }) => {
    const page = await loadPublicPage(
      context.queryClient,
      params.workspaceSlug,
      params.roundRef,
      context.canonicalSearch,
    );

    return { title: page.status === "ok" ? page.round.title : undefined };
  },
  staleTime: 0,
  gcTime: 0,
  headers: () => ({ "Cache-Control": "private, no-store" }),
  head: ({ loaderData, match: { context } }) => {
    const t = webTranslator(context.locale);
    return {
      meta: [
        {
          title: loaderData?.title
            ? t("common:pageTitle", { title: loaderData.title })
            : t("page.round"),
        },
      ],
    };
  },
  component: RoundPage,
  pendingComponent: () => <WorkspaceStatusPage resource="round" status="loading" />,
  errorComponent: () => <WorkspaceStatusPage resource="round" status="unavailable" />,
});
