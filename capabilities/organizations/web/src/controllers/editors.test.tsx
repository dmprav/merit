import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { useDrafts } from "@merit/drafts";

import { teamFixture } from "../../tests/team.fixtures";
import { memberAccessValues, useTeamEditors } from "./editors";

vi.mock(import("@merit/drafts"), async (original) => ({
  ...(await original()),
  useDrafts: vi.fn(),
}));

const update = vi.fn<ReturnType<typeof useDrafts>["update"]>();
let ready = false;
beforeEach(() => {
  ready = false;
  update.mockClear();
  vi.mocked(useDrafts).mockImplementation(() => ({
    drafts: {},
    ready,
    status: ready ? "unavailable" : "restoring",
    storageUnavailable: ready,
    conflicts: new Set(),
    update,
    resolveConflict: vi.fn(),
  }));
});

const show = ({ onChangeMember = vi.fn(), team = teamFixture } = {}) =>
  renderHook(
    ({ scope }) =>
      useTeamEditors({
        team,
        draftScope: scope,
        onInvite: vi.fn(),
        onChangeMember,
        onClose: vi.fn(),
      }),
    { initialProps: { scope: "account" } },
  );

it("initializes a requested invitation only after recovery finishes, including failed recovery", () => {
  const { result, rerender } = show();
  act(() => result.current.openInvitation());
  expect(update).not.toHaveBeenCalled();
  ready = true;
  rerender({ scope: "account" });
  expect(update).toHaveBeenCalledOnce();
  expect(update.mock.calls[0]![0]({})).toMatchObject({
    alder: {
      email: "",
      administration: "none",
      role: "program_manager",
    },
  });
  expect(result.current.storageError).toBe(true);
});

it.each([
  { subject: teamFixture.subject, canAppoint: true },
  { subject: teamFixture.members[1]!, canAppoint: false },
])(
  "shows the administrator invitation option for $subject.administration as $canAppoint",
  ({ subject, canAppoint }) => {
    vi.mocked(useDrafts).mockImplementation((_scope, kind) => ({
      drafts:
        kind === "team-invitations"
          ? {
              alder: {
                requestId: "10000000-0000-4000-8000-000000000001",
                email: "",
                administration: "none",
                role: "member",
              },
            }
          : {},
      ready: true,
      status: "saved",
      storageUnavailable: false,
      conflicts: new Set(),
      update,
      resolveConflict: vi.fn(),
    }));
    const { result } = show({ team: { ...teamFixture, subject } });

    expect(result.current.invitation?.canAppoint).toBe(canAppoint);
  },
);

it("cancels a pending invitation without clearing unseen drafts", () => {
  const { result, rerender } = show();
  act(() => result.current.openInvitation());
  act(() => result.current.closeInvitation());
  ready = true;
  rerender({ scope: "account" });
  expect(update).not.toHaveBeenCalled();
});

it("does not initialize a pending invitation for a different account", () => {
  const { result, rerender } = show();
  act(() => result.current.openInvitation());
  ready = true;
  rerender({ scope: "different-account" });
  expect(update).not.toHaveBeenCalled();
});

it("checks the current invitation set only when explicitly confirming a conflicting access change", async () => {
  const member = teamFixture.members[1]!;
  let drafts: Record<string, unknown> = {
    [`${teamFixture.organization.slug}/${member.userId}`]: {
      value: { administration: member.administration, role: "reviewer" },
      expectedMembershipId: member.membershipId,
      expectedVersion: member.version,
      expectedInvitationIds: ["old-invitation"],
    },
  };
  ready = true;
  vi.mocked(useDrafts).mockImplementation(() => ({
    drafts,
    ready: true,
    status: "saved",
    storageUnavailable: false,
    conflicts: new Set(),
    update: (updater) => {
      drafts = updater(drafts);
      update(updater);
    },
    resolveConflict: vi.fn(),
  }));

  const onChangeMember = vi.fn().mockResolvedValue(null);
  const { result, rerender } = show({ onChangeMember });
  expect(result.current.memberEditor(member).conflict).toBe(false);

  drafts = {
    [`${teamFixture.organization.slug}/${member.userId}`]: {
      value: { administration: "none", role: "reviewer" },
      expectedMembershipId: member.membershipId,
      expectedVersion: member.version,
      expectedInvitationIds: ["old-invitation"],
    },
  };
  rerender({ scope: "account" });
  expect(result.current.memberEditor(member).conflict).toBe(true);

  const editor = result.current.memberEditor(member);
  expect(onChangeMember).not.toHaveBeenCalled();
  await act(() => editor.onSave(editor.draft!));
  expect(onChangeMember).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedMembershipId: member.membershipId,
      expectedMembershipVersion: member.version,
      expectedInvitationIds: teamFixture.invitations
        .filter((item) => item.invitedBy === member.userId)
        .map((item) => item.id),
      administration: "none",
      role: "reviewer",
    }),
  );
});

it("accepts an already-applied access change only for the same membership and a past version", () => {
  const member = teamFixture.members[1]!;
  const key = `${teamFixture.organization.slug}/${member.userId}`;
  const draft = {
    value: { administration: member.administration, role: member.role },
    expectedMembershipId: member.membershipId,
    expectedVersion: member.version - 1,
    expectedInvitationIds: [],
  };
  vi.mocked(useDrafts).mockImplementation(() => ({
    drafts: { [key]: draft },
    ready: true,
    status: "saved",
    storageUnavailable: false,
    conflicts: new Set(),
    update,
    resolveConflict: vi.fn(),
  }));
  const { result, rerender } = show();
  expect(result.current.memberEditor(member).conflict).toBe(false);
  Object.assign(draft, { expectedVersion: member.version, mixedBasis: true });
  rerender({ scope: "account" });
  expect(result.current.memberEditor(member).conflict).toBe(false);
  draft.value.role = member.role === "reviewer" ? "member" : "reviewer";
  rerender({ scope: "account" });
  expect(result.current.memberEditor(member).conflict).toBe(true);
  Object.assign(draft, { mixedBasis: undefined });
  draft.value.role = member.role;
  draft.expectedVersion = member.version + 1;
  rerender({ scope: "account" });
  expect(result.current.memberEditor(member).conflict).toBe(true);
  draft.expectedVersion = member.version - 1;
  draft.expectedMembershipId = "different-membership";
  draft.value.role = "reviewer";
  rerender({ scope: "account" });
  expect(result.current.hasMemberDraft(member)).toBe(false);
  const editor = result.current.memberEditor(member);
  expect(editor.draft).toBeUndefined();
  expect(editor.conflict).toBe(false);
  const newAccess = { administration: "none", role: "program_manager" } as const;
  act(() => editor.onChange(newAccess));
  let writes: Record<string, unknown> = { [key]: draft };
  for (const [change] of update.mock.calls) {
    writes = change(writes);
  }
  expect(writes[key]).toBe(draft);
  expect(Object.values(writes)).toContainEqual(
    expect.objectContaining({
      expectedMembershipId: member.membershipId,
      value: newAccess,
    }),
  );
});

it("retains updated member access writing while the previous access change is saving", async () => {
  const member = teamFixture.members[1]!;
  const key = `${teamFixture.organization.slug}/${member.userId}`;
  const original = {
    value: { administration: member.administration, role: "reviewer" },
    expectedMembershipId: member.membershipId,
    expectedVersion: member.version,
    expectedInvitationIds: [],
  };
  let drafts: Record<string, unknown> = { [key]: original };
  vi.mocked(useDrafts).mockImplementation(() => ({
    drafts,
    ready: true,
    status: "saved",
    storageUnavailable: false,
    conflicts: new Set(),
    resolveConflict: vi.fn(),
    update: (change) => {
      drafts = change(drafts);
    },
  }));
  let finish: (() => void) | undefined;
  const { result, rerender } = renderHook(() =>
    useTeamEditors({
      team: teamFixture,
      onInvite: vi.fn(),
      onClose: vi.fn(),
      onChangeMember: () =>
        new Promise((resolve) => {
          finish = () => resolve(null);
        }),
    }),
  );
  const pending = result.current
    .memberEditor(member)
    .onSave({ administration: "administrator", role: "reviewer" });
  const edited = { ...original, value: { ...original.value, role: "program_manager" } };
  drafts = { [key]: edited };
  rerender();
  await act(async () => {
    finish?.();
    await pending;
  });
  expect(drafts[key]).toEqual(edited);
});

it("treats an unchanged committee reader draft as no change", () => {
  const member = { ...teamFixture.members[1]!, role: "committee_reader" as const };
  const team = { ...teamFixture, members: [teamFixture.members[0]!, member] };
  vi.mocked(useDrafts).mockImplementation(() => ({
    drafts: {
      [`${team.organization.slug}/${member.userId}`]: {
        value: memberAccessValues(member),
        expectedMembershipId: member.membershipId,
        expectedVersion: member.version,
        expectedInvitationIds: ["pending"],
      },
    },
    ready: true,
    status: "saved",
    storageUnavailable: false,
    conflicts: new Set(),
    update,
    resolveConflict: vi.fn(),
  }));
  const { result } = renderHook(() =>
    useTeamEditors({ team, onInvite: vi.fn(), onChangeMember: vi.fn(), onClose: vi.fn() }),
  );

  expect(result.current.hasMemberDraft(member)).toBe(false);
});

it("keeps a draft's other changes but not a committee readership the member no longer holds", () => {
  const member = { ...teamFixture.members[1]!, role: "reviewer" as const };
  const team = { ...teamFixture, members: [teamFixture.members[0]!, member] };
  const key = `${team.organization.slug}/${member.userId}`;
  let drafts: Record<string, unknown> = {
    [key]: {
      value: { administration: "none", role: "committee_reader" },
      expectedMembershipId: member.membershipId,
      expectedVersion: member.version - 1,
      expectedInvitationIds: ["pending"],
    },
  };
  vi.mocked(useDrafts).mockImplementation(() => ({
    drafts,
    ready: true,
    status: "saved",
    storageUnavailable: false,
    conflicts: new Set(),
    update: (change) => {
      drafts = change(drafts);
    },
    resolveConflict: vi.fn(),
  }));
  const { result } = renderHook(() =>
    useTeamEditors({ team, onInvite: vi.fn(), onChangeMember: vi.fn(), onClose: vi.fn() }),
  );
  expect(result.current.memberEditor(member).conflict).toBe(true);

  expect(result.current.memberEditor(member).draft).toEqual({
    administration: "none",
    role: "reviewer",
  });
});
