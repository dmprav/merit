import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet, useParams, useRouterState } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { useRetainDraftPrincipal } from "@merit/drafts";
import type { Workspace } from "@merit/organizations/api";
import {
  ApplicationPage,
  ApplicationShell,
  ApplicationContext,
  ApplicationContextOption,
  ApplicationDocumentationLink,
  ApplicationRecovery,
} from "@merit/ui/application-shell";
import { Brand } from "@merit/ui/brand";
import { Icon } from "@merit/ui/icon";
import { StateMessage } from "@merit/ui/state-message";

import { organizationOptions } from "../features/organizations/data/queries";
import { AdminDrafts } from "../features/organizations/drafts";
import { AdminPageState } from "../shared/admin-page-state";
import { AdminAccount } from "./account";
import { adminContextOptions } from "./data/queries";
import { AdminMessages, AdminReadTime } from "./messages";

const useAdminAccess = (contextFailed: boolean) => {
  const { organizationId } = useParams({ strict: false });

  const organization = useQuery({
    ...organizationOptions(organizationId ?? ""),
    enabled: Boolean(organizationId),
  }).data;
  const context = useQuery(adminContextOptions());
  const admin = context.data;
  const workspaces = admin?.status === "ok" ? admin.workspaces : [];
  const signedOut = admin?.status === "signed_out" || organization?.status === "signed_out";
  const unavailable = contextFailed || context.isError || admin?.status === "unavailable";
  const canAdminister =
    !unavailable &&
    admin?.status === "ok" &&
    admin.canAdminister &&
    organization?.status !== "forbidden" &&
    organization?.status !== "signed_out";

  return {
    workspaces,
    signedOut,
    canAdminister,
    unavailable,
    organizationName: organization?.status === "ok" ? organization.value.name : undefined,
  };
};

const Layout = ({ contextFailed = false }: { contextFailed?: boolean }) => {
  const { t } = useTranslation(["administration", "common"]);
  // Move focus after the previous route's dialog has released its focus scope.
  const pathname = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).pathname,
  });
  const { workspaces, signedOut, canAdminister, unavailable, organizationName } =
    useAdminAccess(contextFailed);
  const workspaceLinks = workspaces.map(workspaceLink);
  const pagePath = pathname.replace(/\/$/, "");
  const isRequests = pagePath === "/admin/access-requests";

  if (!canAdminister) {
    return (
      <ApplicationRecovery
        locationKey={pathname}
        brand="merit"
        account={<AdminAccount />}
        returnLink={
          <Link {...adminRecoveryLocation(signedOut, workspaces)}>
            <Icon name="left" />
            {t("common:backToMerit")}
          </Link>
        }
      >
        {unavailable ? <AdminPageState status="unavailable" returnTo={pathname} /> : <Outlet />}
      </ApplicationRecovery>
    );
  }

  return (
    <ApplicationShell
      brand={
        <Link to="/admin/organizations" aria-label={t("common:home")}>
          <Brand />
        </Link>
      }
      contextLabel={t("administration")}
      locationKey={pathname}
      openNavigationLabel={t("common:openNavigation")}
      closeNavigationLabel={t("common:closeNavigation")}
      identity={
        <ApplicationContext name={t("administration")} label={t("common:switchContext")}>
          {workspaces.length > 1 ? workspaceLinks : undefined}
        </ApplicationContext>
      }
      navigationLabel={t("title")}
      skipLabel={t("common:skipToContent")}
      navigation={
        <>
          <Link to="/admin/organizations" aria-current={!isRequests ? "page" : undefined}>
            <Icon name="layers" />
            {t("organizations")}
          </Link>
          <Link to="/admin/access-requests" aria-current={isRequests ? "page" : undefined}>
            <Icon name="people" />
            {t("requests.title")}
          </Link>
          {workspaces.length === 1 && workspaceLinks}
        </>
      }
      footer={<AdminFooter />}
    >
      <ApplicationPage
        width={adminPageWidth(pagePath)}
        locationKey={pathname}
        breadcrumbLabel={t("breadcrumb")}
        breadcrumb={adminBreadcrumb(pagePath, organizationName, t)}
      >
        <Outlet />
      </ApplicationPage>
    </ApplicationShell>
  );
};

const workspaceLink = (workspace: Workspace) => (
  <Link
    key={workspace.id}
    to={
      workspace.canWorkOnGrants
        ? "/app/$workspaceSlug/rounds"
        : "/app/$workspaceSlug/settings/members"
    }
    params={{ workspaceSlug: workspace.slug }}
  >
    <ApplicationContextOption name={workspace.name} />
  </Link>
);

const adminPageWidth = (pagePath: string) =>
  ["/admin/access-requests", "/admin/organizations"].includes(pagePath) ? "full" : "standard";

const adminRecoveryLocation = (signedOut: boolean, workspaces: Workspace[]) => {
  if (signedOut) {
    return { to: "/" as const };
  }

  const [workspace] = workspaces;
  if (workspaces.length === 1 && workspace) {
    return {
      to: workspace.canWorkOnGrants
        ? ("/app/$workspaceSlug/rounds" as const)
        : ("/app/$workspaceSlug/settings/members" as const),
      params: { workspaceSlug: workspace.slug },
    };
  }

  return { to: workspaces.length > 1 ? ("/app" as const) : ("/" as const) };
};

const adminBreadcrumb = (
  pagePath: string,
  organizationName: string | undefined,
  t: TFunction<"administration">,
) => {
  if (pagePath === "/admin/access-requests") {
    return [t("requests.title")];
  }
  if (pagePath === "/admin/organizations") {
    return [t("organizations")];
  }

  return [
    <Link key="organizations" to="/admin/organizations">
      {t("organizations")}
    </Link>,
    organizationName ?? t("details"),
  ];
};

const DraftLayout = () => {
  const { t } = useTranslation("administration");
  const { data, isPending } = useQuery(adminContextOptions());
  const principal = data?.status === "ok" ? data.draftScope : undefined;
  useRetainDraftPrincipal(principal);
  const scope = data?.status === "ok" && data.canAdminister ? data.draftScope : undefined;
  if (isPending) {
    return <StateMessage title={t("loading")} role="status" />;
  }

  return (
    <AdminDrafts key={scope} scope={scope}>
      <Layout />
    </AdminDrafts>
  );
};

const Administration = () => (
  <AdminMessages>
    <AdminReadTime value={Route.useLoaderData()}>
      <DraftLayout />
    </AdminReadTime>
  </AdminMessages>
);

export const Route = createFileRoute("/_administration")({
  staticData: { documentTheme: "product", activateAccountProvider: true },
  loader: async ({ context }) => {
    await context.queryClient.fetchQuery(adminContextOptions());
    return Date.now();
  },
  staleTime: 0,
  gcTime: 0,
  errorComponent: () => (
    <AdminMessages>
      <Layout contextFailed />
    </AdminMessages>
  ),
  component: Administration,
});

const AdminFooter = () => {
  const { t } = useTranslation(["administration", "common"]);
  return (
    <>
      <ApplicationDocumentationLink
        href="/docs"
        label={t("common:docs")}
        newTabLabel={t("common:docsNewTab")}
      />
      <AdminAccount />
    </>
  );
};
