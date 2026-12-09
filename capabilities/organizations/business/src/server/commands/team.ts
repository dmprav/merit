import type { z } from "zod";

import { permits } from "@merit/access";
import type { Database, Transaction } from "@merit/db";
import { type Actor } from "@merit/identity";

import type { memberInput, changeMemberInput, inviteMemberInput } from "../../api/commands";
import {
  evaluateMemberChange,
  grantsCommitteeReadership,
  organizationAuditActions,
  revokesReviewAccess,
} from "../../domain/index";
import type { Dependencies } from "../dependencies";
import { recordOrganizationEvent } from "../persistence/commands/audit-events";
import type { Invitation } from "../persistence/commands/invitations";
import { lockTeamWorkspaceRow, type LockedWorkspace } from "../persistence/commands/locks";
import * as persistence from "../persistence/commands/team";
import { writeWorkspace } from "../persistence/tenant";
import { fail } from "../result";
import { issueInvitation } from "./issue-invitation";

const workspace = async (tx: Transaction, slug: string, actor: string) => {
  const locked = (await lockTeamWorkspaceRow(tx, slug)) ?? fail("not_found");
  const member =
    (await persistence.readSubject(tx, locked.organizationId, actor)) ?? fail("forbidden");
  return { locked, member };
};

export const checkTeamIssuer = async (tx: Transaction, invitation: Invitation) => {
  const issuer =
    (await persistence.readIssuer(tx, invitation.organizationId, invitation.invitedBy)) ??
    fail("forbidden");
  if (!permits(issuer, "manage_invitation", invitation)) {
    fail("forbidden");
  }
};

export const inviteMember = (
  db: Database,
  actor: Actor,
  input: z.infer<typeof inviteMemberInput>,
  invitationKey: Dependencies["invitationKey"],
) =>
  writeWorkspace(db, actor.userId, input.workspaceSlug, async (tx) => {
    const { locked, member } = await workspace(tx, input.workspaceSlug, actor.userId);
    const { organization } = locked;
    if (
      !permits(member, "manage_invitation", {
        organizationId: organization.id,
        administration: input.administration,
      })
    ) {
      fail("forbidden");
    }

    const previous = await persistence.findInvitationById(tx, input.requestId);
    if (previous) {
      if (
        previous.organizationId !== organization.id ||
        previous.email !== input.email ||
        previous.invitedBy !== actor.userId ||
        previous.administration !== input.administration ||
        previous.role !== input.role ||
        previous.purpose !== "team"
      ) {
        fail("invalid_input");
      }

      return { organization, invitation: null };
    }
    if (await persistence.findMemberByEmail(tx, organization.id, input.email)) {
      fail("membership_conflict");
    }
    if (await persistence.findPendingInvitation(tx, organization.id, input.email)) {
      fail("invitation_exists");
    }

    const invitation = await issueInvitation(
      tx,
      {
        purpose: "team",
        id: input.requestId,
        organizationId: organization.id,
        email: input.email,
        administration: input.administration,
        role: input.role,
      },
      actor,
      invitationKey,
    );
    await recordOrganizationEvent(tx, {
      organizationId: organization.id,
      actor,
      action: organizationAuditActions.invitationIssued,
      target: { type: "team_invitation", id: invitation.record.id, name: input.email },
      details: {
        invitationId: invitation.record.id,
        email: input.email,
        administration: input.administration,
        role: input.role,
      },
    });

    return { organization, invitation };
  });

const lockPendingInvitation = async (
  tx: Transaction,
  slug: string,
  actor: Actor,
  invitationId: string,
) => {
  const { locked, member } = await workspace(tx, slug, actor.userId);
  const { organization } = locked;
  if (!permits(member, "manage_members", member)) {
    fail("forbidden");
  }
  const invitation =
    (await persistence.findTeamInvitation(tx, organization.id, invitationId)) ?? fail("not_found");
  if (!permits(member, "manage_invitation", invitation)) {
    fail("forbidden");
  }
  if (invitation.acceptedAt) {
    fail("already_joined");
  }
  if (invitation.revokedAt) {
    fail("revoked");
  }

  return { organization, invitation };
};

export const resendTeamInvitation = (
  db: Database,
  slug: string,
  actor: Actor,
  invitationId: string,
  invitationKey: Dependencies["invitationKey"],
) =>
  writeWorkspace(db, actor.userId, slug, async (tx) => {
    const { organization, invitation: previous } = await lockPendingInvitation(
      tx,
      slug,
      actor,
      invitationId,
    );
    await persistence.revokeInvitation(tx, previous.id);
    const invitation = await issueInvitation(
      tx,
      {
        purpose: "team",
        organizationId: organization.id,
        email: previous.email,
        administration: previous.administration,
        role: previous.role,
      },
      actor,
      invitationKey,
    );
    await recordOrganizationEvent(tx, {
      organizationId: organization.id,
      actor,
      action: organizationAuditActions.invitationReplaced,
      target: { type: "team_invitation", id: previous.id, name: previous.email },
      details: {
        invitationId: previous.id,
        replacementId: invitation.record.id,
        email: previous.email,
      },
    });

    return { organization, invitation };
  });

export const revokeTeamInvitation = (
  db: Database,
  slug: string,
  actor: Actor,
  invitationId: string,
) =>
  writeWorkspace(db, actor.userId, slug, async (tx) => {
    const { organization, invitation } = await lockPendingInvitation(tx, slug, actor, invitationId);
    await persistence.revokeInvitation(tx, invitation.id);
    await recordOrganizationEvent(tx, {
      organizationId: organization.id,
      actor,
      action: organizationAuditActions.invitationRevoked,
      target: { type: "team_invitation", id: invitationId, name: invitation.email },
      details: {
        invitationId,
        email: invitation.email,
      },
    });
  });

export const changeMember = (
  db: Database,
  actor: Actor,
  input: z.infer<typeof memberInput> | z.infer<typeof changeMemberInput>,
  revokeReviewAccess: Dependencies["revokeReviewAccess"],
) =>
  writeWorkspace(db, actor.userId, input.workspaceSlug, async (tx) => {
    const { locked, member } = await workspace(tx, input.workspaceSlug, actor.userId);
    if (!permits(member, "manage_members", member)) {
      fail("forbidden");
    }

    const target =
      (await persistence.readMember(tx, locked.organizationId, input.userId)) ?? fail("not_found");
    const decision = evaluateMemberChange(member, target, "role" in input ? input : null);
    if (decision.status !== "ok") {
      return fail(decision.status);
    }

    const { access, revokeIssuedInvitations } = decision.value;
    if (
      target.membershipId !== input.expectedMembershipId ||
      target.version < input.expectedMembershipVersion
    ) {
      fail("conflict");
    }

    if (access && access.role === target.role && access.administration === target.administration) {
      return {
        userId: target.userId,
        membershipId: target.membershipId,
        membershipVersion: target.version,
        removed: false,
        unchanged: true as const,
      };
    }
    if (target.version !== input.expectedMembershipVersion) {
      fail("conflict");
    }
    // Checked after conflicts so a stale request to keep a changed role asks for a fresh review.
    if (grantsCommitteeReadership(target.role, access?.role ?? null)) {
      fail("invalid_input");
    }
    return applyMemberAccess(locked, actor, target, {
      access,
      revokeIssuedInvitations,
      expectedInvitationIds: input.expectedInvitationIds,
      revokeReviewAccess,
    });
  });

type MemberTarget = NonNullable<Awaited<ReturnType<typeof persistence.readMember>>>;

/** Writes an already-authorized access change and its audit event. */
const applyMemberAccess = async (
  locked: LockedWorkspace<"update">,
  actor: Actor,
  target: MemberTarget,
  change: {
    access: Parameters<typeof persistence.writeMemberAccess>[3];
    revokeIssuedInvitations: boolean;
    expectedInvitationIds: Parameters<typeof revokeMemberInvitations>[2];
    revokeReviewAccess: Dependencies["revokeReviewAccess"];
  },
) => {
  const { tx, organizationId } = locked;
  const { access } = change;
  const revokedInvitationIds = change.revokeIssuedInvitations
    ? await revokeMemberInvitations(tx, target, change.expectedInvitationIds)
    : [];
  if (revokesReviewAccess(target.role, access?.role ?? null)) {
    await revokeMemberReviews(locked, actor, target, change.revokeReviewAccess);
  }
  await persistence.writeMemberAccess(tx, organizationId, target.userId, access);
  const targetName = target.name ?? target.email;
  await recordOrganizationEvent(tx, {
    organizationId,
    actor,
    action: access
      ? organizationAuditActions.accessChanged
      : organizationAuditActions.memberRemoved,
    target: { type: "membership", id: target.userId, name: targetName },
    details: {
      userId: target.userId,
      targetName,
      before: { role: target.role, administration: target.administration },
      after: access,
      revokedInvitationIds,
    },
  });

  return {
    userId: target.userId,
    membershipId: target.membershipId,
    membershipVersion: access ? target.version + 1 : null,
    removed: access === null,
  };
};

const revokeMemberReviews = async (
  locked: LockedWorkspace<"update">,
  actor: Actor,
  member: Pick<MemberTarget, "membershipId" | "userId">,
  revokeReviewAccess: Dependencies["revokeReviewAccess"],
) => {
  const author = await persistence.readMember(locked.tx, locked.organizationId, actor.userId);
  await revokeReviewAccess(locked, {
    membershipId: member.membershipId,
    userId: member.userId,
    actor,
    name: author?.name ?? author?.email ?? actor.userId,
  });
};

const revokeMemberInvitations = async (
  tx: Transaction,
  member: { organizationId: string; userId: string },
  expectedIds: string[],
) => {
  const issued = await persistence.readIssuedInvitations(tx, member.organizationId, member.userId);
  const ids = issued.map((invitation) => invitation.id);
  if ([...ids].sort().join() !== [...expectedIds].sort().join()) {
    fail("conflict");
  }
  await persistence.revokeIssuedInvitations(tx, member.organizationId, member.userId);
  return ids;
};
