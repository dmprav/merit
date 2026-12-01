import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import { teamFixture } from "../../tests/team.fixtures";
import type { TeamData } from "../contracts/team";
import { OrganizationMessagesProvider } from "../messages";
import { useTeam } from "./team";

const teamData = (overrides: Partial<TeamData>): TeamData => ({
  team: teamFixture,
  fetching: false,
  invite: vi.fn(),
  changeMember: vi.fn(),
  removeMember: vi.fn(),
  revoke: vi.fn(),
  resend: vi.fn(),
  refresh: vi.fn().mockResolvedValue(undefined),
  refreshAfterSave: vi.fn().mockResolvedValue(undefined),
  ...overrides,
});

// The server rejects an invitation accepted or revoked since the team was read
// (capabilities/organizations/business/src/server/commands/team.ts lockPendingInvitation).
// The row must leave the directory instead of offering Resend and Revoke that always fail.
it.each([
  { operation: "resend", status: "already_joined" },
  { operation: "resend", status: "revoked" },
  { operation: "revoke", status: "already_joined" },
  { operation: "revoke", status: "revoked" },
] as const)(
  "refreshes the team when $operation finds the invitation $status elsewhere",
  async ({ operation, status }) => {
    const data = teamData({ [operation]: vi.fn().mockResolvedValue({ status }) });
    const { result } = renderHook(
      () => useTeam({ data, onClose: vi.fn(), onCommitted: vi.fn() }),
      { wrapper: OrganizationMessagesProvider },
    );

    await act(async () => {
      await result.current[operation](teamFixture.invitations[0]!);
    });

    expect(data.refresh).toHaveBeenCalledOnce();
  },
);
