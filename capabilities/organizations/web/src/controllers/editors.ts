import { useLayoutEffect, useState } from "react";
import { z } from "zod";

import { permits } from "@merit/access";
import { sameDraftValue, useDrafts } from "@merit/drafts";
import { memberAccess, teamAccess } from "@merit/organizations/api";
import { revokesIssuedInvitations } from "@merit/organizations/domain";

import type { Team, Member, InviteInput, ChangeMemberInput } from "../contracts/team";

export type Access = z.infer<typeof memberAccess>;

const invitationDraftSchema = teamAccess.extend({ email: z.string(), requestId: z.string() });

export type InviteDraft = z.infer<typeof invitationDraftSchema>;

const accessDraftSchema = z.object({
  mixedBasis: z.literal(true).optional(),
  value: memberAccess,
  expectedMembershipId: z.string(),
  expectedVersion: z.number(),
  expectedInvitationIds: z.array(z.string()),
});

type AccessDraft = z.infer<typeof accessDraftSchema>;

const newInvitation = (): InviteDraft => ({
  requestId: crypto.randomUUID(),
  email: "",
  administration: "none",
  role: "program_manager",
});

const hasInvitation = (draft: InviteDraft | null) =>
  Boolean(
    draft && (draft.email || draft.administration !== "none" || draft.role !== "program_manager"),
  );

const memberBaseline = (team: Team, member: Member) => ({
  expectedMembershipId: member.membershipId,
  expectedVersion: member.version,
  expectedInvitationIds: team.invitations
    .filter((i) => i.invitedBy === member.userId)
    .map((i) => i.id),
});

export const memberRequest = (
  team: Team,
  member: Member,
  baseline = memberBaseline(team, member),
) => ({
  workspaceSlug: team.organization.slug,
  userId: member.userId,
  expectedMembershipId: baseline.expectedMembershipId,
  expectedMembershipVersion: baseline.expectedVersion,
  expectedInvitationIds: baseline.expectedInvitationIds,
});

type UseTeamEditorsOptions = {
  team: Team;
  draftScope?: string;
  onInvite: (input: InviteInput) => Promise<string | null>;
  onChangeMember: (input: ChangeMemberInput) => Promise<string | null>;
  onClose: () => void;
};

export const useTeamEditors = ({
  team,
  draftScope,
  onInvite,
  onChangeMember,
  onClose,
}: UseTeamEditorsOptions) => {
  const {
    drafts: invitations,
    update: updateInvitations,
    storageUnavailable: invitationStorageError,
    ready: invitationReady,
    status: invitationStatus,
  } = useDrafts(draftScope, "team-invitations", { version: 1, schema: invitationDraftSchema });
  const access = useMemberEditors({ team, draftScope, onChangeMember, onClose });

  const workspaceSlug = team.organization.slug;
  const inviteDraft = invitations[workspaceSlug] ?? null;
  const [requestedInvitation, setRequestedInvitation] = useState<string | null>(null);
  const invitationScope = `${draftScope ?? ""}/${workspaceSlug}`;

  useLayoutEffect(() => {
    if (invitationReady && requestedInvitation === invitationScope && !inviteDraft) {
      updateInvitations((current) => ({
        ...current,
        [workspaceSlug]: newInvitation(),
      }));
    }
  }, [
    invitationReady,
    requestedInvitation,
    invitationScope,
    inviteDraft,
    updateInvitations,
    workspaceSlug,
  ]);

  const setInviteDraft = (value: InviteDraft | null) =>
    updateInvitations((current) => ({ ...current, [workspaceSlug]: value ?? undefined }));

  const canAppoint = permits(team.subject, "manage_administrators", team.subject);

  return {
    invitationReady,
    memberReady: access.ready,
    storageConflict: invitationStatus === "conflict" || access.storageConflict,
    storageError: invitationStorageError || access.storageError,
    invitationChanged: hasInvitation(inviteDraft),
    openInvitation: () => setRequestedInvitation(invitationScope),
    closeInvitation: () => {
      setRequestedInvitation(null);
      if (invitationReady && !hasInvitation(inviteDraft)) {
        setInviteDraft(null);
      }
    },
    hasMemberDraft: access.hasMemberDraft,
    invitation: inviteDraft
      ? {
          draft: inviteDraft,
          canAppoint,
          onChange: setInviteDraft,
          onCancel: onClose,
          onDiscard: () => {
            onClose();
            setInviteDraft(null);
          },
          onSave: async (values: InviteDraft) => {
            const problem = await onInvite({ ...values, workspaceSlug });
            if (!problem) {
              setInviteDraft(null);
            }
            return problem;
          },
        }
      : null,
    memberEditor: access.memberEditor,
  };
};

const sameIdSet = (left: string[], right: string[]) => {
  const rightIds = new Set(right);
  const leftIds = new Set(left);
  return leftIds.size === rightIds.size && [...leftIds].every((id) => rightIds.has(id));
};

export const memberAccessValues = (member: Member): Access => ({
  administration: member.administration === "none" ? "none" : "administrator",
  role: member.role,
});

// A kept committee readership no longer applies once the member holds another role.
const rebasedAccess = (value: Access, member: Member): Access =>
  value.role === "committee_reader" && member.role !== "committee_reader"
    ? { ...value, role: member.role }
    : value;

const matchesMemberAccess = (value: Access, member: Member) =>
  value.role === member.role && value.administration === memberAccessValues(member).administration;

const hasMemberAccessConflict = (
  team: UseTeamEditorsOptions["team"],
  member: Member,
  saved: AccessDraft | undefined,
) => {
  if (!saved) {
    return false;
  }
  const baseline = memberBaseline(team, member);
  return (
    saved.expectedVersion > member.version ||
    ((saved.mixedBasis || saved.expectedVersion < member.version) &&
      !matchesMemberAccess(saved.value, member)) ||
    (revokesIssuedInvitations(member.administration, saved.value.administration) &&
      !sameIdSet(saved.expectedInvitationIds, baseline.expectedInvitationIds))
  );
};

type AccessStore = ReturnType<typeof useDrafts<AccessDraft>>;

const updateMemberDraft = ({
  updateAccess,
  draftScopeKey,
  member,
  team,
  saved,
  value,
}: {
  updateAccess: AccessStore["update"];
  draftScopeKey: string;
  member: Member;
  team: Team;
  saved: AccessDraft | undefined;
  value: Access;
}) => {
  const before = saved?.value ?? memberAccessValues(member);
  const initial = { ...memberBaseline(team, member), value: before };
  if (!saved) {
    // Establish the values the editor displayed before its first change.
    updateAccess((current) => ({
      ...current,
      [draftScopeKey]: current[draftScopeKey] ?? initial,
    }));
  }
  updateAccess((current) => {
    const previous = current[draftScopeKey] ?? initial;
    return {
      ...current,
      [draftScopeKey]: {
        ...previous,
        value: {
          administration:
            before.administration === value.administration
              ? previous.value.administration
              : value.administration,
          role: before.role === value.role ? previous.value.role : value.role,
        },
      },
    };
  });
};

const buildMemberEditor = ({
  team,
  member,
  draftScopeKey,
  saved,
  updateAccess,
  onChangeMember,
  onClose,
}: {
  team: Team;
  member: Member;
  draftScopeKey: string;
  saved: AccessDraft | undefined;
  updateAccess: AccessStore["update"];
  onChangeMember: UseTeamEditorsOptions["onChangeMember"];
  onClose: () => void;
}) => {
  const serverConflict = hasMemberAccessConflict(team, member, saved);

  const clear = (cleanClose = false) =>
    updateAccess(
      (current) =>
        sameDraftValue(current[draftScopeKey], saved)
          ? { ...current, [draftScopeKey]: undefined }
          : current,
      cleanClose,
    );

  return {
    member,
    team,
    onCancel: () => {
      if (saved && !serverConflict && matchesMemberAccess(saved.value, member)) {
        clear(true);
      }
      onClose();
    },
    onDiscard: () => {
      clear();
      onClose();
    },
    draft: saved && serverConflict ? rebasedAccess(saved.value, member) : saved?.value,
    conflict: serverConflict,
    onChange: (value: Access) => {
      updateMemberDraft({ updateAccess, draftScopeKey, member, team, saved, value });
    },
    onSave: async (values: Access) => {
      const problem = await onChangeMember({
        ...memberRequest(team, member, serverConflict ? undefined : saved),
        ...values,
      });
      if (!problem) {
        clear();
      } else if (saved) {
        updateAccess((current) =>
          current[draftScopeKey] ? current : { ...current, [draftScopeKey]: saved },
        );
      }
      return problem;
    },
  };
};

const useMemberEditors = ({
  team,
  draftScope,
  onChangeMember,
  onClose,
}: Pick<UseTeamEditorsOptions, "team" | "draftScope" | "onChangeMember" | "onClose">) => {
  const {
    drafts: accessDrafts,
    update: updateAccess,
    storageUnavailable: accessStorageError,
    ready: accessReady,
    status: accessStatus,
  } = useDrafts(draftScope, "team-access", {
    version: 1,
    schema: accessDraftSchema,
    syncFields: true,
  });
  const workspaceSlug = team.organization.slug;

  const accessKey = (member: Member) => {
    const legacyKey = `${workspaceSlug}/${member.userId}`;
    const membershipKey = `${legacyKey}/${member.membershipId}`;
    // Resume existing drafts only for the membership on which the edits began.
    if (
      !accessDrafts[membershipKey] &&
      accessDrafts[legacyKey]?.expectedMembershipId === member.membershipId
    ) {
      return legacyKey;
    }
    return membershipKey;
  };

  return {
    ready: accessReady,
    storageConflict: accessStatus === "conflict",
    storageError: accessStorageError,
    hasMemberDraft: (member: Member) => {
      const draft = accessDrafts[accessKey(member)];
      return Boolean(
        draft &&
        (hasMemberAccessConflict(team, member, draft) || !matchesMemberAccess(draft.value, member)),
      );
    },
    memberEditor: (member: Member) => {
      const draftScopeKey = accessKey(member);
      return buildMemberEditor({
        team,
        member:
          team.members.find((current) => current.membershipId === member.membershipId) ?? member,
        draftScopeKey,
        saved: accessDrafts[draftScopeKey],
        updateAccess,
        onChangeMember,
        onClose,
      });
    },
  };
};
