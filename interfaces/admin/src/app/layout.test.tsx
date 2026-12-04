import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { readDraftStorage, seedDraftStorage } from "@merit/drafts/testing";
import type { Workspace } from "@merit/organizations/api";
import { createQueryClient } from "@merit/query";

import { organizationOptions, organizationsOptions } from "../features/organizations/data/queries";
import {
  listOrganizations,
  readOrganization,
} from "../features/organizations/data/server/organizations.functions";
import { readAdminContext } from "./data/admin-context.functions";
import { Route } from "./layout";

vi.mock("./data/admin-context.functions", () => ({ readAdminContext: vi.fn() }));

vi.mock("../features/organizations/data/server/organizations.functions", () => ({
  listOrganizations: vi.fn(),
  readOrganization: vi.fn(),
}));
vi.mock("./account", () => ({ AdminAccount: () => null }));

const grantWorkspace: Workspace = {
  id: "org-1",
  name: "Alder Foundation",
  slug: "alder",
  kind: "standard",
  demoExpiresAt: null,
  role: "program_manager",
  administration: "none",
  canWorkOnGrants: true,
  canViewTeam: true,
  canAssessGrants: true,
};
const teamWorkspace: Workspace = {
  ...grantWorkspace,
  id: "org-2",
  name: "Birch Trust",
  slug: "birch",
  role: "member",
  administration: "administrator",
  canWorkOnGrants: false,
  canViewTeam: true,
  canAssessGrants: false,
};

const reviewerWorkspace: Workspace = {
  ...grantWorkspace,
  id: "org-3",
  name: "Cedar Fund",
  slug: "cedar",
  role: "reviewer",
  canWorkOnGrants: false,
  canViewTeam: false,
};

const workspaceRoutes: Record<string, string> = {
  alder: "/app/$workspaceSlug/rounds",
  birch: "/app/$workspaceSlug/settings/members",
  cedar: "/app/$workspaceSlug/work",
};

const renderPage = async (
  path: string,
  contextStatus: "ok" | "unavailable" | "signed_out" = "ok",
  pageStatus: "ok" | "forbidden" | "signed_out" | "not_found" = "ok",
  canAdminister = true,
  workspaces: Workspace[] = [],
) => {
  const client = createQueryClient();
  vi.mocked(readAdminContext).mockResolvedValue(
    contextStatus === "ok"
      ? { status: "ok" as const, canAdminister, draftScope: "operator-test", workspaces }
      : { status: contextStatus },
  );
  client.setQueryData(organizationsOptions().queryKey, () => {
    if (pageStatus === "ok") {
      return { status: "ok" as const, value: [] };
    }
    if (pageStatus === "signed_out") {
      return { status: "signed_out" as const };
    }

    return { status: "forbidden" as const };
  });
  client.setQueryData(organizationOptions("org-1").queryKey, () =>
    pageStatus === "ok"
      ? {
          status: "ok" as const,
          value: {
            id: "org-1",
            name: "Alder Foundation",
            slug: "alder",
            hasOwner: false,
            owner: null,
            invitation: null,
            canOpenWorkspace: false,
          },
        }
      : { status: pageStatus },
  );
  const root = createRootRoute();
  Route.update({ getParentRoute: () => root, id: "_administration" } as Parameters<
    typeof Route.update
  >[0]);
  const children = [
    "/admin/organizations/",
    "/admin/organizations/$organizationId",
    "/admin/access-requests",
  ].map((path) =>
    createRoute({ getParentRoute: () => Route, path, component: () => <h1>Page content</h1> }),
  );
  const router = createRouter({
    context: {
      queryClient: client,
      workspaceHomeLocation: ({ slug }: Workspace) => ({
        to: workspaceRoutes[slug],
        params: { workspaceSlug: slug },
      }),
    },
    routeTree: root.addChildren([Route.addChildren(children)]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  return contextStatus !== "ok" ||
    !canAdminister ||
    pageStatus === "forbidden" ||
    pageStatus === "signed_out"
    ? screen.findByRole("main")
    : screen.findByRole("navigation", { name: "Breadcrumb" });
};

it("drops another account's local drafts for a signed-in visitor who cannot administer", async () => {
  await seedDraftStorage("other-person", "contacts", { note: { text: "secret" } });
  await seedDraftStorage("operator-test", "contacts", { note: { text: "mine" } });

  await renderPage("/admin/organizations", "ok", "ok", false);

  await waitFor(async () => {
    expect(await readDraftStorage("other-person", "contacts")).toEqual({});
  });
  expect(await readDraftStorage("operator-test", "contacts")).toEqual({ note: { text: "mine" } });
});

it("drops another account's local drafts when the operator session is known", async () => {
  await seedDraftStorage("other-person", "contacts", { note: { text: "secret" } });
  await seedDraftStorage("operator-test", "contacts", { note: { text: "mine" } });

  await renderPage("/admin/organizations");

  await waitFor(async () => {
    expect(await readDraftStorage("other-person", "contacts")).toEqual({});
  });
  expect(await readDraftStorage("operator-test", "contacts")).toEqual({ note: { text: "mine" } });
});

it.each([
  ["/admin/organizations", "Organizations"],
  ["/admin/organizations/", "Organizations"],
  ["/admin/organizations/org-1", "Alder Foundation"],
  ["/admin/access-requests", "Access requests"],
  ["/admin/access-requests/", "Access requests"],
])("labels %s as %s for an operator without workspace memberships", async (path, expected) => {
  const breadcrumb = await renderPage(path);

  expect(within(breadcrumb).getAllByRole("listitem").at(-1)).toHaveTextContent(expected);
});

it.each(["/admin/organizations/org-1", "/admin/organizations/org-1/"])(
  "links back to organizations from %s",
  async (path) => {
    const breadcrumb = await renderPage(path);

    expect(within(breadcrumb).getByRole("link", { name: "Organizations" })).toHaveAttribute(
      "href",
      "/admin/organizations",
    );
  },
);

it.each(["forbidden", "signed_out"] as const)(
  "omits organization context for %s pages",
  async (status) => {
    await renderPage("/admin/organizations/org-1", "unavailable", status);

    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Merit" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("main")).toHaveFocus();
  },
);

it("keeps the parent destination for an operator's missing organization", async () => {
  const breadcrumb = await renderPage("/admin/organizations/org-1", "ok", "not_found");

  expect(breadcrumb).toHaveTextContent("Organization details");
  expect(within(breadcrumb).getByRole("link", { name: "Organizations" })).toHaveAttribute(
    "href",
    "/admin/organizations",
  );
});

it("opens access requests without reading organization records", async () => {
  vi.mocked(listOrganizations).mockClear();
  vi.mocked(readOrganization).mockClear();
  const breadcrumb = await renderPage("/admin/access-requests");

  expect(breadcrumb).toHaveTextContent("Access requests");
  expect(listOrganizations).not.toHaveBeenCalled();
  expect(readOrganization).not.toHaveBeenCalled();
});

it.each(["signed_out", "unavailable"] as const)(
  "does not infer operator status from a cached page when context is %s",
  async (status) => {
    await renderPage("/admin/organizations/org-1", status);
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Merit" })).toHaveAttribute("href", "/");
  },
);

it("keeps nonoperators in recovery even with a cached organization", async () => {
  await renderPage("/admin/organizations/org-1", "ok", "ok", false);
  expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).not.toBeInTheDocument();
});

it.each([
  { workspaces: [], destination: "/" },
  { workspaces: [grantWorkspace], destination: "/app/alder/rounds" },
  { workspaces: [teamWorkspace], destination: "/app/birch/settings/members" },
  { workspaces: [reviewerWorkspace], destination: "/app/cedar/work" },
  { workspaces: [grantWorkspace, teamWorkspace], destination: "/app" },
])(
  "returns nonoperators to $destination from their available workspaces",
  async ({ workspaces, destination }) => {
    await renderPage("/admin/organizations/org-1", "ok", "ok", false, workspaces);

    expect(screen.getByRole("link", { name: "Back to Merit" })).toHaveAttribute(
      "href",
      destination,
    );
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).not.toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveFocus();
  },
);

it("uses workspace recovery when an organization read denies a cached operator", async () => {
  await renderPage("/admin/organizations/org-1", "ok", "forbidden", true, [teamWorkspace]);

  expect(screen.getByRole("link", { name: "Back to Merit" })).toHaveAttribute(
    "href",
    "/app/birch/settings/members",
  );
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).not.toBeInTheDocument();
});

it.each([[grantWorkspace], [grantWorkspace, teamWorkspace]])(
  "ignores cached workspace destinations when the organization read reports signed out (%#)",
  async (...workspaces) => {
    await renderPage("/admin/organizations/org-1", "ok", "signed_out", true, workspaces);

    expect(screen.getByRole("link", { name: "Back to Merit" })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).not.toBeInTheDocument();
  },
);

const workspaceLinks = () =>
  screen
    .queryAllByRole("link")
    .filter((link) => link.getAttribute("href")?.startsWith("/app/"))
    .map((link) => [link.textContent, link.getAttribute("href")]);

it.each([
  { label: "no workspace", workspaces: [], navigation: [] },
  {
    label: "one grant workspace as a rounds link",
    workspaces: [grantWorkspace],
    navigation: [["Alder Foundation", "/app/alder/rounds"]],
  },
  {
    label: "one team workspace as a members link",
    workspaces: [teamWorkspace],
    navigation: [["Birch Trust", "/app/birch/settings/members"]],
  },
  {
    label: "one reviewer workspace as a work link",
    workspaces: [reviewerWorkspace],
    navigation: [["Cedar Fund", "/app/cedar/work"]],
  },
])(
  "offers operators $label in navigation without a switcher",
  async ({ workspaces, navigation }) => {
    await renderPage("/admin/organizations", "ok", "ok", true, workspaces);

    expect(workspaceLinks()).toEqual(navigation);
    expect(
      screen.queryByRole("button", { name: "Administration: Switch workspace" }),
    ).not.toBeInTheDocument();
  },
);

it("offers operators several workspaces only as switcher options", async () => {
  await renderPage("/admin/organizations", "ok", "ok", true, [
    grantWorkspace,
    teamWorkspace,
    reviewerWorkspace,
  ]);
  const user = userEvent.setup();

  expect(workspaceLinks()).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Administration: Switch workspace" }));
  await screen.findByRole("link", { name: "Alder Foundation" });
  expect(workspaceLinks()).toEqual([
    ["Alder Foundation", "/app/alder/rounds"],
    ["Birch Trust", "/app/birch/settings/members"],
    ["Cedar Fund", "/app/cedar/work"],
  ]);
});

it("loads admin context before rendering and offers a retry when it is unavailable", async () => {
  await renderPage("/admin/organizations", "unavailable");
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(screen.queryByText("Page content")).not.toBeInTheDocument();
});
