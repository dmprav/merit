import { render, screen, within } from "@testing-library/react";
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

let accessDrafts: Record<string, unknown> = {};
const updateAccess = vi.fn<ReturnType<typeof useDrafts>["update"]>();

beforeEach(() => {
  accessDrafts = {};
  updateAccess.mockReset();
  vi.mocked(useDrafts).mockImplementation((_scope, kind) => ({
    drafts: kind === "team-access" ? accessDrafts : {},
    ready: true,
    status: "saved",
    storageUnavailable: false,
    conflicts: new Set(),
    update: kind === "team-access" ? updateAccess : vi.fn(),
    resolveConflict: vi.fn(),
  }));
});

const show = () => {
  const data: TeamData = {
    team: teamFixture,
    fetching: false,
    invite: vi.fn(),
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
  return { data, refresh };
};

it.each(["Close", "Close dialog", "Escape"])(
  "dismissing Edit access with %s after changing a field back leaves nothing to resume",
  async (dismissal) => {
    const member = teamFixture.members[1]!;
    const user = userEvent.setup();
    const { data, refresh } = show();
    await user.click(screen.getByRole("button", { name: "Actions for Morgan Lee" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit access" }));
    const dialog = screen.getByRole("dialog", { name: "Edit access for Morgan Lee" });
    const role = within(dialog).getByRole("button", { name: /Grant-work access/ });
    const original = role.textContent;
    await user.click(role);
    await user.click(screen.getByRole("option", { name: /^Reviewer/ }));
    await user.click(within(dialog).getByRole("button", { name: /Grant-work access/ }));
    await user.click(screen.getByRole("option", { name: /^No grant-work access/ }));
    expect(within(dialog).getByRole("button", { name: /Grant-work access/ }).textContent).toBe(
      original,
    );

    if (dismissal === "Escape") {
      await user.keyboard("{Escape}");
    } else {
      await user.click(within(dialog).getByRole("button", { name: dismissal }));
    }
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // A colleague then changes Morgan's access.
    data.team = {
      ...teamFixture,
      members: teamFixture.members.map((entry) =>
        entry.userId === member.userId
          ? { ...entry, role: "reviewer", version: entry.version + 1 }
          : entry,
      ),
    };
    refresh();

    await user.click(screen.getByRole("button", { name: "Actions for Morgan Lee" }));
    expect(screen.queryByRole("menuitem", { name: "Resume editing access" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Edit access" })).toBeInTheDocument();
  },
);
