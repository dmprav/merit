import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { OrganizationMessagesProvider } from "@merit/organizations-web/messages";
import { createQueryClient } from "@merit/query";

import { WorkspaceNavigationContext } from "../workspace/workspace-navigation";
import {
  readTeam,
  inviteMember,
  removeMember,
  changeMember,
  resendMemberInvitation,
  revokeMemberInvitation,
} from "./data/server/team.functions";
import { TeamView } from "./team-view";

vi.mock("./data/server/team.functions", () => ({
  readTeam: vi.fn(),
  inviteMember: vi.fn(),
  changeMember: vi.fn(),
  removeMember: vi.fn(),
  resendMemberInvitation: vi.fn(),
  revokeMemberInvitation: vi.fn(),
}));
import { teamFixture as initial } from "@merit/organizations-web/testing";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readTeam).mockResolvedValue({ status: "ok", value: initial });
  vi.mocked(inviteMember).mockImplementation(async ({ data }) => ({
    status: "ok",
    value: { invitationId: data.requestId },
  }));
  vi.mocked(removeMember).mockImplementation(async ({ data }) => ({
    status: "ok",
    value: {
      userId: data.userId,
      membershipId: data.expectedMembershipId,
      membershipVersion: null,
      removed: true,
    },
  }));
  vi.mocked(changeMember).mockImplementation(async ({ data }) => ({
    status: "ok",
    value: {
      userId: data.userId,
      membershipId: data.expectedMembershipId,
      membershipVersion: data.expectedMembershipVersion + 1,
      removed: false,
    },
  }));
  vi.mocked(resendMemberInvitation).mockImplementation(async ({ data }) => ({
    status: "ok",
    value: { invitationId: "replacement", replacesInvitationId: data.invitationId },
  }));
  vi.mocked(revokeMemberInvitation).mockImplementation(async ({ data }) => ({
    status: "ok",
    value: { invitationId: data.invitationId },
  }));
});

const show = async (data = initial, draftScope?: string) => {
  const workspaceLoader = vi.fn();
  const membersLoader = vi.fn();
  const root = createRootRoute();
  const product = createRoute({ getParentRoute: () => root, id: "_product" });
  const workspace = createRoute({
    getParentRoute: () => product,
    path: "app/$workspaceSlug",
    loader: workspaceLoader,
  });
  const members = createRoute({
    getParentRoute: () => workspace,
    path: "settings/members",
    loader: membersLoader,
    component: () => <TeamView initial={data} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([product.addChildren([workspace.addChildren([members])])]),
    history: createMemoryHistory({ initialEntries: ["/app/alder/settings/members"] }),
    defaultStaleTime: Infinity,
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={createQueryClient()}>
      <OrganizationMessagesProvider>
        <WorkspaceNavigationContext value={{ workspaces: [], canAdminister: false, draftScope }}>
          <RouterProvider router={router} />
        </WorkspaceNavigationContext>
      </OrganizationMessagesProvider>
    </QueryClientProvider>,
  );
  workspaceLoader.mockClear();
  membersLoader.mockClear();
  return { ...view, workspaceLoader, membersLoader };
};

it("sends removal through the team server functions and revalidates every route but the members page", async () => {
  const user = userEvent.setup();
  const { workspaceLoader, membersLoader } = await show();
  await user.click(screen.getByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove from organization" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Remove from organization" }),
  );

  await waitFor(() => expect(workspaceLoader).toHaveBeenCalled());
  expect(membersLoader).not.toHaveBeenCalled();
  expect(removeMember).toHaveBeenCalledWith({
    data: {
      workspaceSlug: "alder",
      userId: "admin",
      expectedMembershipId: "00000000-0000-4000-a000-000000000002",
      expectedMembershipVersion: 3,
      expectedInvitationIds: ["pending"],
    },
  });
  expect(readTeam).toHaveBeenCalledWith(
    expect.objectContaining({ data: { workspaceSlug: "alder" } }),
  );
});

const openInvitationActions = async (user: ReturnType<typeof userEvent.setup>) => {
  await show();
  await user.click(screen.getByRole("tab", { name: /Invitations/ }));
  await user.click(
    screen.getByRole("button", { name: "Actions for invitation to colleague@example.test" }),
  );
};

it("sends an invitation resend to its own server function", async () => {
  const user = userEvent.setup();
  await openInvitationActions(user);
  await user.click(await screen.findByRole("menuitem", { name: "Resend" }));

  await waitFor(() =>
    expect(resendMemberInvitation).toHaveBeenCalledWith({
      data: { workspaceSlug: "alder", invitationId: "pending" },
    }),
  );
  expect(revokeMemberInvitation).not.toHaveBeenCalled();
});

it("sends an invitation revocation to its own server function", async () => {
  const user = userEvent.setup();
  await openInvitationActions(user);
  await user.click(await screen.findByRole("menuitem", { name: "Revoke" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revoke" }));

  await waitFor(() =>
    expect(revokeMemberInvitation).toHaveBeenCalledWith({
      data: { workspaceSlug: "alder", invitationId: "pending" },
    }),
  );
  expect(resendMemberInvitation).not.toHaveBeenCalled();
});

it("keeps unsaved access drafts in the workspace draft scope", async () => {
  sessionStorage.clear();
  const user = userEvent.setup();
  const first = await show(initial, "team-draft-test");
  await user.click(await screen.findByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit access" }));
  await user.click(await screen.findByRole("button", { name: /Grant-work access/ }));
  await user.click(await screen.findByRole("option", { name: /^Program manager/ }));
  await user.click(screen.getByRole("button", { name: "Close" }));
  first.unmount();
  await show(initial, "team-draft-test");

  await user.click(await screen.findByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(await screen.findByRole("menuitem", { name: "Resume editing access" }));
  expect(
    await screen.findByRole("button", { name: /Program manager Grant-work access/ }),
  ).toBeVisible();

  sessionStorage.clear();
});
