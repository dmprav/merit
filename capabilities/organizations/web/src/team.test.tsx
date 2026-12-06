import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, assert, beforeEach, expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";
import { waitForWithTimers } from "@merit/test-support/ui/timers";
import { Section } from "@merit/ui/sections";
import { Toasts } from "@merit/ui/toast";

import { teamFixture as initial } from "../tests/team.fixtures";
import type { TeamTransport } from "./contracts/team";
import { OrganizationMessagesProvider } from "./messages";
import { TeamWork } from "./team";

const transport = {
  read: vi.fn<TeamTransport["read"]>(),
  invite: vi.fn<TeamTransport["invite"]>(),
  changeMember: vi.fn<TeamTransport["changeMember"]>(),
  removeMember: vi.fn<TeamTransport["removeMember"]>(),
  resend: vi.fn<TeamTransport["resend"]>(),
  revoke: vi.fn<TeamTransport["revoke"]>(),
};
const revalidateAccess = vi.fn<() => Promise<void>>();
const [pendingInvitation] = initial.invitations;
assert(pendingInvitation, "the team fixture has an outstanding invitation");

beforeEach(() => {
  vi.clearAllMocks();
  revalidateAccess.mockResolvedValue(undefined);
  transport.read.mockResolvedValue({ status: "ok", value: initial });
  transport.invite.mockImplementation(async (data) => ({
    status: "ok",
    value: { invitationId: data.requestId },
  }));
  transport.removeMember.mockImplementation(async (data) => ({
    status: "ok",
    value: {
      userId: data.userId,
      membershipId: data.expectedMembershipId,
      membershipVersion: null,
      removed: true,
    },
  }));
  transport.changeMember.mockImplementation(async (data) => ({
    status: "ok",
    value: {
      userId: data.userId,
      membershipId: data.expectedMembershipId,
      membershipVersion: data.expectedMembershipVersion + 1,
      removed: false,
    },
  }));
  transport.resend.mockImplementation(async (data) => ({
    status: "ok",
    value: { invitationId: "replacement", replacesInvitationId: data.invitationId },
  }));
  transport.revoke.mockImplementation(async (data) => ({
    status: "ok",
    value: { invitationId: data.invitationId },
  }));
});

afterEach(() => vi.useRealTimers());

const show = (data = initial, draftScope?: string, settings?: ReactNode) =>
  render(
    <QueryClientProvider client={createQueryClient()}>
      <OrganizationMessagesProvider>
        <TeamWork
          initial={data}
          draftScope={draftScope}
          transport={transport}
          revalidateAccess={revalidateAccess}
          settings={settings}
        />
        <Toasts />
      </OrganizationMessagesProvider>
    </QueryClientProvider>,
  );

it("groups settings and the team directory as sibling sections under the page title", () => {
  show(
    initial,
    undefined,
    <Section title="Merit AI">
      <p>Chat and AI reviews are enabled.</p>
    </Section>,
  );

  const outline = screen
    .getAllByRole("heading")
    .map((heading) => `${heading.tagName} ${heading.textContent}`);
  expect(outline).toEqual(["H1 Members & access", "H2 Merit AI", "H2 Workspace directory"]);
  const settings = screen.getByRole("region", { name: "Merit AI" });
  const directory = screen.getByRole("region", { name: "Workspace directory" });
  expect(settings.nextElementSibling).toBe(directory);
  const tabs = within(directory).getByRole("tablist", { name: "Team sections" });
  expect(within(tabs).getByRole("tab", { name: /^Members/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(within(tabs).getByRole("tab", { name: /^Invitations/ })).toBeVisible();
  expect(within(directory).getByRole("table", { name: "Members" })).toBeVisible();
});

it("shows a read-only directory to program managers without workspace settings", () => {
  show(
    {
      ...initial,
      subject: { ...initial.subject, administration: "none" },
      invitations: [],
    },
    undefined,
    false,
  );

  expect(screen.getByRole("heading", { name: /^Members /, level: 2 })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Workspace directory" })).not.toBeInTheDocument();
  expect(screen.getByText("Morgan Lee")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Refresh" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Actions for/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Invite member" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Edit access" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: /Invitations/ })).not.toBeInTheDocument();
});

it("hides the owner and peer administrators from an administrator's access actions", () => {
  show({
    ...initial,
    subject: { ...initial.subject, userId: "admin", administration: "administrator" },
    members: [
      ...initial.members,
      {
        membershipId: "00000000-0000-4000-a000-000000000003",
        userId: "peer",
        organizationId: "alder",
        name: "Peer Admin",
        email: "peer@example.test",
        administration: "administrator",
        role: "program_manager",
        active: true,
        version: 1,
      },
      {
        membershipId: "00000000-0000-4000-a000-000000000004",
        userId: "member",
        organizationId: "alder",
        name: "Casey Member",
        email: "casey@example.test",
        administration: "none",
        role: "program_manager",
        active: true,
        version: 1,
      },
    ],
  });

  expect(screen.queryByRole("button", { name: "Actions for Dana Reed" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Actions for Peer Admin" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Actions for Morgan Lee" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Actions for Casey Member" })).toBeVisible();
});

it("protects the owner from removal", async () => {
  const user = userEvent.setup();
  show();
  const owner = screen.getByText("Dana Reed").closest("tr");
  assert(owner);
  await user.click(within(owner).getByRole("button", { name: "Actions for Dana Reed" }));

  expect(screen.getByRole("menuitem", { name: "Edit access" })).toBeVisible();
  expect(
    screen.queryByRole("menuitem", { name: "Remove from organization" }),
  ).not.toBeInTheDocument();
});

it("reviews handover and invitation revocation before removing a member and restores useful focus", async () => {
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove from organization" }));
  const dialog = screen.getByRole("dialog", { name: "Remove Morgan Lee from Alder Foundation?" });

  expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
  expect(dialog).toHaveTextContent("This also revokes 1 invitation they sent");
  expect(within(dialog).queryByText("colleague@example.test")).not.toBeInTheDocument();
  expect(dialog).toHaveTextContent("Merit cannot list their outstanding work yet.");
  expect(transport.removeMember).not.toHaveBeenCalled();

  transport.read.mockResolvedValue({
    status: "ok",
    value: { ...initial, members: initial.members.slice(0, 1), invitations: [] },
  });
  await user.click(within(dialog).getByRole("button", { name: "Remove from organization" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(transport.removeMember).toHaveBeenCalledWith({
    workspaceSlug: "alder",
    userId: "admin",
    expectedMembershipId: "00000000-0000-4000-a000-000000000002",
    expectedMembershipVersion: 3,
    expectedInvitationIds: ["pending"],
  });
  expect(screen.queryByText("Morgan Lee")).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("tab", { name: /Members/ })).toHaveFocus());

  await user.click(await screen.findByRole("tab", { name: /Invitations 0/ }));

  expect(screen.getByText("No outstanding invitations.")).toBeVisible();
  expect(revalidateAccess).toHaveBeenCalledOnce();
});

const startInvitation = async (user: ReturnType<typeof userEvent.setup>) => {
  show();
  await user.click(await screen.findByRole("button", { name: "Invite member" }));
  const dialog = screen.getByRole("dialog", { name: "Invite member" });
  await user.type(
    within(dialog).getByRole("textbox", { name: "Email address" }),
    "next@example.test",
  );
  return dialog;
};

it("keeps the entries and reuses the request ID after a failed invitation", async () => {
  const user = userEvent.setup();
  const dialog = await startInvitation(user);
  transport.invite.mockResolvedValueOnce({ status: "unavailable" });
  await user.click(within(dialog).getByRole("button", { name: "Invite member" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Your entries are preserved");
  expect(within(dialog).getByRole("textbox", { name: "Email address" })).toHaveValue(
    "next@example.test",
  );

  await user.click(within(dialog).getByRole("button", { name: "Invite member" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(transport.invite).toHaveBeenCalledTimes(2);
  const [first, second] = transport.invite.mock.calls;
  assert(first && second);
  expect(second[0].requestId).toBe(first[0].requestId);
});

it("keeps a saved invitation distinct from a failed team refresh", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const dialog = await startInvitation(user);
  transport.read.mockRejectedValue(new Error("offline"));
  await user.click(within(dialog).getByRole("button", { name: "Invite member" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(
    await screen.findByRole("alertdialog", {
      name: "Invitation saved. Check its email delivery status below.",
    }),
  ).toBeVisible();
  await waitFor(() => expect(screen.getByRole("tab", { name: /Invitations/ })).toHaveFocus());

  const warning = await waitForWithTimers(() =>
    screen.getByRole("alertdialog", {
      name: "Saved, but the latest team could not be loaded.",
    }),
  );
  // A failed refresh leaves the team available for further work.
  expect(screen.getByRole("button", { name: "Invite member" })).toBeEnabled();

  transport.read.mockClear().mockResolvedValue({ status: "ok", value: initial });
  screen.getByRole("tab", { name: /Invitations/ }).blur();
  await user.click(within(warning).getByRole("button", { name: "Refresh" }));

  await waitFor(() =>
    expect(
      screen.queryByRole("alertdialog", {
        name: "Saved, but the latest team could not be loaded.",
      }),
    ).not.toBeInTheDocument(),
  );
  await waitFor(() => expect(screen.getByRole("tab", { name: /Invitations/ })).toHaveFocus());
  expect(transport.read).toHaveBeenCalledOnce();
  expect(transport.invite).toHaveBeenCalledOnce();
});

it("keeps a stale edit open for recovery instead of announcing success", async () => {
  const user = userEvent.setup();
  show();
  const member = screen.getByText("Morgan Lee").closest("tr");
  assert(member);
  await user.click(within(member).getByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit access" }));
  const dialog = screen.getByRole("dialog", { name: "Edit access for Morgan Lee" });
  transport.changeMember.mockResolvedValueOnce({ status: "conflict" });
  await user.click(within(dialog).getByRole("button", { name: "Save access" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Check the current details");
  expect(dialog).toBeVisible();
  expect(revalidateAccess).toHaveBeenCalledOnce();
  expect(transport.changeMember).toHaveBeenCalledOnce();
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("shows the revocation count when demoting an administrator and clears the warning when retaining administration", async () => {
  const user = userEvent.setup();
  show();
  const member = screen.getByText("Morgan Lee").closest("tr");
  assert(member);
  await user.click(within(member).getByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit access" }));
  const dialog = screen.getByRole("dialog", { name: "Edit access for Morgan Lee" });

  expect(within(dialog).queryByText("colleague@example.test")).not.toBeInTheDocument();

  await user.click(within(dialog).getByRole("button", { name: /Organization responsibility/ }));
  await user.click(await screen.findByRole("option", { name: /^Member/ }));

  expect(within(dialog).getByText("Saving revokes 1 invitation.")).toBeVisible();

  await user.click(within(dialog).getByRole("button", { name: /Organization responsibility/ }));
  await user.click(await screen.findByRole("option", { name: /^Administrator/ }));

  expect(within(dialog).queryByText("Saving revokes 1 invitation.")).not.toBeInTheDocument();
});

it("returns focus to the member menu after cancelling removal", async () => {
  const user = userEvent.setup();
  show();
  const trigger = screen.getByRole("button", { name: "Actions for Morgan Lee" });
  await user.click(trigger);
  await user.click(await screen.findByRole("menuitem", { name: "Remove from organization" }));
  await user.keyboard("{Escape}");

  await waitFor(() => expect(trigger).toHaveFocus());
  expect(transport.removeMember).not.toHaveBeenCalled();
});

it("keeps removal pending and preserves consequences after failure", async () => {
  const user = userEvent.setup();
  let finish: ((value: Awaited<ReturnType<typeof transport.removeMember>>) => void) | undefined;
  transport.removeMember.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  show();
  await user.click(await screen.findByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove from organization" }));
  const dialog = screen.getByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Remove from organization" }));

  expect(within(dialog).getByRole("button", { name: "Removing member…" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(within(dialog).getByRole("button", { name: "Close dialog" })).toBeDisabled();

  await user.keyboard("{Escape}");

  expect(dialog).toBeVisible();

  assert(finish);
  finish({ status: "conflict" });

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Check the current details");
  expect(dialog).toHaveTextContent("This also revokes 1 invitation they sent");
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeEnabled();
});

it("refreshes removal consequences in place and sends the new revision only on confirmation", async () => {
  const user = userEvent.setup();
  const member = initial.members.find((item) => item.name === "Morgan Lee")!;
  show();
  await user.click(screen.getByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove from organization" }));

  transport.removeMember.mockResolvedValueOnce({ status: "conflict" });
  transport.read.mockResolvedValueOnce({
    status: "ok",
    value: {
      ...initial,
      members: initial.members.map((item) =>
        item === member ? { ...item, version: item.version + 1 } : item,
      ),
      invitations: [...initial.invitations, { ...pendingInvitation, id: "another-invitation" }],
    },
  });
  const dialog = within(screen.getByRole("dialog"));
  await user.click(dialog.getByRole("button", { name: "Remove from organization" }));
  expect(await dialog.findByText(/also revokes 2 invitations/)).toBeVisible();
  expect(transport.removeMember).toHaveBeenCalledTimes(1);
  await user.click(dialog.getByRole("button", { name: "Remove from organization" }));
  expect(transport.removeMember).toHaveBeenLastCalledWith(
    expect.objectContaining({
      expectedMembershipVersion: member.version + 1,
      expectedInvitationIds: [pendingInvitation.id, "another-invitation"],
    }),
  );
});

it("confirms revocation from the invitation menu and restores focus to invitations", async () => {
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("tab", { name: /Invitations/ }));
  const trigger = screen.getByRole("button", {
    name: "Actions for invitation to colleague@example.test",
  });
  await user.click(trigger);
  await user.click(await screen.findByRole("menuitem", { name: "Revoke" }));
  let dialog = screen.getByRole("dialog", { name: "Revoke invitation?" });

  expect(dialog).toHaveTextContent("colleague@example.test");
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();

  await user.keyboard("{Escape}");

  await waitFor(() => expect(trigger).toHaveFocus());
  expect(transport.revoke).not.toHaveBeenCalled();

  await user.click(trigger);
  await user.click(await screen.findByRole("menuitem", { name: "Revoke" }));
  dialog = screen.getByRole("dialog", { name: "Revoke invitation?" });
  transport.read.mockResolvedValue({ status: "ok", value: { ...initial, invitations: [] } });
  await user.click(within(dialog).getByRole("button", { name: "Revoke" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(transport.revoke).toHaveBeenCalledWith({
    workspaceSlug: "alder",
    invitationId: "pending",
  });
  expect(await screen.findByText("No outstanding invitations.")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("tab", { name: /Invitations/ })).toHaveFocus());
});

it("preserves the invitation and confirmation after a failed revocation, then retries", async () => {
  const user = userEvent.setup();
  show();
  await user.click(screen.getByRole("tab", { name: /Invitations/ }));
  await user.click(
    screen.getByRole("button", { name: "Actions for invitation to colleague@example.test" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Revoke" }));
  const dialog = screen.getByRole("dialog", { name: "Revoke invitation?" });
  transport.revoke.mockResolvedValueOnce({ status: "unavailable" });
  await user.click(within(dialog).getByRole("button", { name: "Revoke" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Revocation couldn’t be completed",
  );
  expect(dialog).toHaveTextContent("colleague@example.test");
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeEnabled();
  expect(within(dialog).queryByText("Work to hand over")).not.toBeInTheDocument();
  expect(transport.read).not.toHaveBeenCalled();

  transport.read.mockResolvedValue({ status: "ok", value: { ...initial, invitations: [] } });
  await user.click(within(dialog).getByRole("button", { name: "Revoke" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(transport.revoke).toHaveBeenCalledTimes(2);
  expect(transport.revoke).toHaveBeenLastCalledWith({
    workspaceSlug: "alder",
    invitationId: "pending",
  });
  expect(await screen.findByText("No outstanding invitations.")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("tab", { name: /Invitations/ })).toHaveFocus());
});

it.each([
  { status: "already_joined", message: /already been accepted/ },
  { status: "revoked", message: /already been revoked or replaced/ },
] as const)(
  "keeps the $status explanation when the refresh removes the invitation being revoked",
  async ({ status, message }) => {
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole("tab", { name: /Invitations/ }));
    await user.click(
      screen.getByRole("button", { name: "Actions for invitation to colleague@example.test" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Revoke" }));
    const dialog = screen.getByRole("dialog", { name: "Revoke invitation?" });
    transport.revoke.mockResolvedValueOnce({ status });
    transport.read.mockResolvedValue({ status: "ok", value: { ...initial, invitations: [] } });
    await user.click(within(dialog).getByRole("button", { name: "Revoke" }));

    expect(await screen.findByRole("dialog")).toHaveTextContent(message);
    expect(transport.read).toHaveBeenCalledOnce();
  },
);

it("resends an invitation from its action menu and keeps failed sending recoverable", async () => {
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("tab", { name: /Invitations/ }));
  const trigger = screen.getByRole("button", {
    name: "Actions for invitation to colleague@example.test",
  });
  const invitations = screen.getByRole("table", { name: "Invitations" });
  expect(within(invitations).getByText("Email sending failed")).toBeVisible();
  transport.resend.mockResolvedValueOnce({ status: "unavailable" });
  await user.click(trigger);
  await user.click(await screen.findByRole("menuitem", { name: "Resend" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("We couldn’t complete this action");
  await waitFor(() => expect(trigger).toHaveFocus());

  transport.read.mockResolvedValue({
    status: "ok",
    value: {
      ...initial,
      invitations: [{ ...pendingInvitation, id: "replacement", delivery: "sent" }],
    },
  });
  await user.click(trigger);
  await user.click(await screen.findByRole("menuitem", { name: "Resend" }));

  expect(
    await screen.findByRole("alertdialog", {
      name: "Invitation saved. Check its email delivery status below.",
    }),
  ).toBeVisible();
  expect(screen.queryByText(/We couldn’t complete this action/)).not.toBeInTheDocument();
  expect(transport.resend).toHaveBeenLastCalledWith({
    workspaceSlug: "alder",
    invitationId: "pending",
  });
  await waitFor(() =>
    expect(within(invitations).queryByText("Email sending failed")).not.toBeInTheDocument(),
  );
  await waitFor(() => expect(trigger).toHaveFocus());
});

it("lets administrators manage ordinary invitations but protects administrator invitations", async () => {
  const user = userEvent.setup();
  const administratorInvite = {
    ...pendingInvitation,
    id: "admin-invite",
    email: "admin@example.test",
    administration: "administrator" as const,
  };
  show({
    ...initial,
    subject: { ...initial.subject, administration: "administrator" },
    invitations: [...initial.invitations, administratorInvite],
  });
  await user.click(await screen.findByRole("tab", { name: /Invitations/ }));
  const invitations = screen.getByRole("table", { name: "Invitations" });

  expect(within(invitations).getByText("admin@example.test")).toBeVisible();
  expect(
    within(invitations).queryByRole("button", {
      name: "Actions for invitation to admin@example.test",
    }),
  ).not.toBeInTheDocument();
  expect(
    within(invitations).queryByRole("button", {
      name: "Resend invitation to admin@example.test",
    }),
  ).not.toBeInTheDocument();

  await user.click(
    within(invitations).getByRole("button", {
      name: "Actions for invitation to colleague@example.test",
    }),
  );

  expect(screen.getByRole("menuitem", { name: "Resend" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Revoke" })).toBeVisible();
});

it("shows one directory at a time with counts and keyboard access to invitations", async () => {
  const user = userEvent.setup();
  show();
  const members = screen.getByRole("tab", { name: "Members 2" });

  expect(members).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("table", { name: "Members" })).toBeVisible();
  expect(screen.queryByRole("table", { name: "Invitations" })).not.toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "Invitations 1" })).toHaveAccessibleDescription(
    "Expired or failed invitations need attention",
  );

  members.focus();
  await user.keyboard("{ArrowRight}");

  expect(screen.getByRole("tab", { name: "Invitations 1" })).toHaveFocus();
  expect(screen.getByRole("table", { name: "Invitations" })).toBeVisible();
  expect(screen.queryByRole("table", { name: "Members" })).not.toBeInTheDocument();
});

it("keeps the invitation draft across tab changes and reveals the invitation after saving", async () => {
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Invite member" }));
  let dialog = screen.getByRole("dialog", { name: "Invite member" });
  await user.type(
    within(dialog).getByRole("textbox", { name: "Email address" }),
    "next@example.test",
  );
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await user.click(await screen.findByRole("tab", { name: /Invitations/ }));
  await user.click(await screen.findByRole("tab", { name: /Members/ }));
  await user.click(await screen.findByRole("button", { name: "Resume invitation" }));
  dialog = screen.getByRole("dialog", { name: "Invite member" });

  expect(within(dialog).getByRole("textbox", { name: "Email address" })).toHaveValue(
    "next@example.test",
  );

  transport.read.mockResolvedValue({
    status: "ok",
    value: {
      ...initial,
      invitations: [{ ...pendingInvitation, email: "next@example.test", delivery: "sent" }],
    },
  });
  await user.click(within(dialog).getByRole("button", { name: "Invite member" }));

  await waitFor(() =>
    expect(screen.getByRole("tab", { name: "Invitations 1" })).toHaveAttribute(
      "aria-selected",
      "true",
    ),
  );
  expect(screen.getByText("next@example.test")).toBeVisible();
  expect(screen.getByRole("tab", { name: "Invitations 1" })).not.toHaveAccessibleDescription();
  await waitFor(() => expect(screen.getByRole("tab", { name: "Invitations 1" })).toHaveFocus());
});

it("restores an access draft after reload without silently accepting a newer membership version", async () => {
  sessionStorage.clear();
  const user = userEvent.setup();
  const first = show(initial, "team-draft-test");
  await user.click(await screen.findByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit access" }));
  await user.click(await screen.findByRole("button", { name: /Grant-work access/ }));
  await user.click(await screen.findByRole("option", { name: /^Program manager/ }));
  await user.click(within(screen.getByRole("form")).getByRole("button", { name: "Close" }));

  const actions = screen.getByRole("button", { name: "Actions for Morgan Lee" });
  expect(actions).toHaveAttribute("data-draft");
  expect(actions).toHaveAccessibleDescription("Resume editing access");
  expect(screen.queryByRole("button", { name: "Resume editing access" })).not.toBeInTheDocument();

  first.unmount();
  const changed = {
    ...initial,
    members: initial.members.map((member) => ({ ...member, version: member.version + 1 })),
  };
  transport.read.mockResolvedValue({ status: "ok", value: changed });
  show(changed, "team-draft-test");
  await user.click(await screen.findByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(await screen.findByRole("menuitem", { name: "Resume editing access" }));

  expect(screen.getByRole("button", { name: "Confirm access change" })).toBeEnabled();
  expect(screen.getByText(/Current access:/)).toBeVisible();
  expect(screen.getByRole("button", { name: /Program manager Grant-work access/ })).toBeVisible();

  await user.click(await screen.findByRole("button", { name: "Discard changes" }));

  expect(screen.queryByRole("button", { name: "Resume editing access" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Actions for Morgan Lee" })).not.toHaveAttribute(
    "data-draft",
  );
  expect(transport.changeMember).not.toHaveBeenCalled();

  sessionStorage.clear();
});

it.each(["reviewer", "program_manager"] as const)(
  "explains assignment termination and explicit reinstatement before removing a %s",
  async (role) => {
    const user = userEvent.setup();
    show({
      ...initial,
      members: initial.members.map((member) =>
        member.userId === "admin" ? { ...member, role } : member,
      ),
    });
    await user.click(screen.getByRole("button", { name: "Actions for Morgan Lee" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove from organization" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Their review assignments will also end.");
    expect(dialog).toHaveTextContent(
      "Their private drafts, submitted assessments, authorship, account, and other organization memberships are preserved.",
    );
    expect(dialog).toHaveTextContent(
      "After they rejoin as a reviewer or program manager, a program manager must explicitly reinstate each assignment.",
    );
    expect(transport.removeMember).not.toHaveBeenCalled();
  },
);
