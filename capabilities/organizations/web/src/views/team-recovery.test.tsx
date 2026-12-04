import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { useDrafts } from "@merit/drafts";

import { teamFixture } from "../../tests/team.fixtures";
import type { TeamData } from "../contracts/team";
import { OrganizationMessagesProvider } from "../messages";
import { TeamView } from "./team-view";

vi.mock(import("@merit/drafts"), async (original) => ({
  ...(await original()),
  useDrafts: vi.fn(),
}));

const invitation = {
  requestId: "10000000-0000-4000-8000-000000000001",
  email: "unfinished@example.test",
  administration: "none",
  role: "program_manager",
};
const updateInvitations = vi.fn();
const updateAccess = vi.fn<ReturnType<typeof useDrafts>["update"]>();
let invitationReady = false;
let accessReady = false;
let accessDrafts: Record<string, unknown> = {};

beforeEach(() => {
  invitationReady = false;
  accessReady = false;
  accessDrafts = {};
  updateInvitations.mockClear();
  updateAccess.mockClear();
  vi.mocked(useDrafts).mockImplementation((_scope, kind) => ({
    drafts: kind === "team-access" ? accessDrafts : invitationReady ? { alder: invitation } : {},
    ready: kind === "team-invitations" ? invitationReady : accessReady,
    status: "restoring",
    storageUnavailable: false,
    conflicts: new Set(),
    update: kind === "team-invitations" ? updateInvitations : updateAccess,
    resolveConflict: vi.fn(),
  }));
});

const show = () => {
  const data: TeamData = {
    team: teamFixture,
    fetching: false,
    invite: vi.fn().mockResolvedValue({ status: "unavailable" }),
    changeMember: vi.fn(),
    removeMember: vi.fn(),
    resend: vi.fn(),
    revoke: vi.fn(),
    refresh: vi.fn(),
    refreshAfterSave: vi.fn(),
  };

  const page = () => (
    <OrganizationMessagesProvider>
      <TeamView data={data} draftScope="account" />
    </OrganizationMessagesProvider>
  );

  const view = render(page());

  const refresh = () => view.rerender(page());

  updateAccess.mockImplementation((update) => {
    accessDrafts = update(accessDrafts);
    refresh();
  });
  return {
    data,
    refresh,
    recover: (kind: "invitation" | "access") => {
      if (kind === "invitation") {
        invitationReady = true;
      } else {
        accessReady = true;
      }
      refresh();
    },
  };
};

it("shows the team while restoring and waits only for invitation drafts before opening recovered writing", async () => {
  const user = userEvent.setup();
  const { data, recover } = show();
  expect(screen.getByRole("table", { name: "Members" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Invite member" }));
  const dialog = screen.getByRole("dialog", { name: "Invite member" });
  expect(within(dialog).getByText("Preparing editor…")).toBeVisible();
  expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
  expect(updateInvitations).not.toHaveBeenCalled();
  recover("invitation");
  expect(await within(dialog).findByRole("textbox", { name: "Email address" })).toHaveValue(
    invitation.email,
  );
  await user.click(within(dialog).getByRole("button", { name: "Invite member" }));
  expect(data.invite).toHaveBeenCalledWith({ ...invitation, workspaceSlug: "alder" });
});

it("closing during restoration leaves recovered invitations unchanged and does not reopen", async () => {
  const user = userEvent.setup();
  const { recover } = show();
  await user.click(screen.getByRole("button", { name: "Invite member" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Close dialog" }),
  );
  recover("invitation");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(updateInvitations).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Resume invitation" }));
  expect(screen.getByRole("textbox", { name: "Email address" })).toHaveValue(invitation.email);
});

it("opens member access as soon as its own store is ready while invitations still restore", async () => {
  const user = userEvent.setup();
  const { recover } = show();
  await user.click(screen.getByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(screen.getByRole("menuitem", { name: "Edit access" }));
  const dialog = screen.getByRole("dialog", { name: "Edit access for Morgan Lee" });
  expect(within(dialog).getByText("Preparing editor…")).toBeVisible();
  expect(within(dialog).queryByRole("form")).not.toBeInTheDocument();
  recover("access");
  expect(await within(dialog).findByRole("button", { name: "Save access" })).toBeEnabled();
  expect(updateAccess).not.toHaveBeenCalled();
  expect(updateInvitations).not.toHaveBeenCalled();
});

it("closes member access without recreating a shared draft removed by another tab", async () => {
  const member = teamFixture.members[1]!;
  accessDrafts = {
    [`alder/${member.userId}`]: {
      value: { role: "reviewer", administration: "administrator" },
      expectedVersion: member.version,
      expectedMembershipId: member.membershipId,
      expectedInvitationIds: [],
    },
  };
  const user = userEvent.setup();
  const { recover } = show();
  recover("access");
  await user.click(screen.getByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(screen.getByRole("menuitem", { name: /edit access|resume/i }));
  expect(screen.getByRole("dialog", { name: "Edit access for Morgan Lee" })).toBeVisible();
  accessDrafts = {};
  recover("access");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(updateAccess).not.toHaveBeenCalled();
});

it.each([
  {
    menuItem: "Edit access",
    title: "Edit access for Casey Member",
    action: "Save access",
  },
  {
    menuItem: "Remove from organization",
    title: "Remove Casey Member from Alder Foundation?",
    action: "Remove from organization",
  },
])(
  "replaces the $menuItem dialog when the member becomes an administrator",
  async ({ menuItem, title, action }) => {
    const subject = teamFixture.members[1]!;
    const member = {
      ...subject,
      membershipId: "00000000-0000-4000-a000-000000000003",
      userId: "member",
      name: "Casey Member",
      email: "casey@example.test",
      administration: "none" as const,
    };
    const user = userEvent.setup();
    const { data, recover, refresh } = show();
    data.team = { ...teamFixture, subject, members: [...teamFixture.members, member] };
    recover("access");

    await user.click(screen.getByRole("button", { name: "Actions for Casey Member" }));
    await user.click(screen.getByRole("menuitem", { name: menuItem }));
    expect(
      within(screen.getByRole("dialog", { name: title })).getByRole("button", { name: action }),
    ).toBeEnabled();

    data.team = {
      ...data.team,
      members: [
        ...teamFixture.members,
        { ...member, administration: "administrator", version: member.version + 1 },
      ],
    };
    refresh();

    expect(screen.queryByRole("dialog", { name: title })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Review the latest team" })).toHaveTextContent(
      "This action is no longer available for the current team.",
    );
  },
);

it("refreshes pristine access fields with the membership version used by Save", async () => {
  const { data, refresh, recover } = show();
  const user = userEvent.setup();
  recover("access");
  await user.click(screen.getByRole("button", { name: "Actions for Morgan Lee" }));
  await user.click(screen.getByRole("menuitem", { name: "Edit access" }));
  const member = teamFixture.members[1]!;
  data.team = {
    ...teamFixture,
    members: teamFixture.members.map((entry) =>
      entry.userId === member.userId
        ? { ...member, role: "reviewer", version: member.version + 1 }
        : entry,
    ),
  };
  refresh();
  expect(screen.getByRole("button", { name: /Grant-work access/ })).toHaveTextContent("Reviewer");
  vi.mocked(data.changeMember).mockResolvedValue({ status: "unavailable" });
  await user.click(screen.getByRole("button", { name: "Save access" }));
  expect(data.changeMember).toHaveBeenCalledWith(
    expect.objectContaining({
      role: "reviewer",
      expectedMembershipVersion: member.version + 1,
    }),
  );
});

it.each([false, true])(
  "resumes the preserved access after a failed save (later peer edit: %s)",
  async (peerEdited) => {
    const member = teamFixture.members[1]!;
    const key = `alder/${member.userId}`;
    const saved = {
      value: { role: "reviewer", administration: "administrator" },
      expectedVersion: member.version,
      expectedMembershipId: member.membershipId,
      expectedInvitationIds: [],
    };
    accessDrafts = { [key]: saved };
    const user = userEvent.setup();
    const { data, recover } = show();
    let resolve!: (value: { status: "unavailable" }) => void;
    const promise = new Promise<{ status: "unavailable" }>((done) => {
      resolve = done;
    });
    vi.mocked(data.changeMember).mockReturnValue(promise);
    recover("access");
    await user.click(screen.getByRole("button", { name: "Actions for Morgan Lee" }));
    await user.click(screen.getByRole("menuitem", { name: /edit access|resume/i }));
    await user.click(screen.getByRole("button", { name: "Save access" }));
    await waitFor(() => expect(data.changeMember).toHaveBeenCalledOnce());
    accessDrafts = {};
    recover("access");
    const dialog = within(screen.getByRole("dialog", { name: "Edit access for Morgan Lee" }));
    expect(dialog.getByRole("button", { name: /Grant-work access/ })).toHaveTextContent("Reviewer");
    if (peerEdited) {
      accessDrafts = { [key]: { ...saved, value: { ...saved.value, role: "program_manager" } } };
      recover("access");
    }
    await act(async () => resolve({ status: "unavailable" }));
    expect(dialog.getByRole("alert")).toHaveTextContent("Your entries are preserved");
    await user.click(dialog.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Actions for Morgan Lee" }));
    await user.click(screen.getByRole("menuitem", { name: "Resume editing access" }));
    expect(screen.getByRole("button", { name: /Grant-work access/ })).toHaveTextContent(
      peerEdited ? "Program manager" : "Reviewer",
    );
  },
);
