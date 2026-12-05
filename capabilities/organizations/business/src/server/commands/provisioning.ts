import { permits } from "@merit/access";
import type { Database, Transaction } from "@merit/db";
import { type Actor } from "@merit/identity";

import { invitationProblem, organizationAuditActions } from "../../domain/index";
import type { Dependencies } from "../dependencies";
import { recordOrganizationEvent } from "../persistence/commands/audit-events";
import { lockOrganization } from "../persistence/commands/invitations";
import * as persistence from "../persistence/commands/provisioning";
import { findInvitation } from "../persistence/invitations";
import { writeScoped } from "../persistence/tenant";
import { fail } from "../result";
import { issueInvitation } from "./issue-invitation";
import { checkTeamIssuer } from "./team";

const notJoined = async (tx: Transaction, id: string) => {
  const state = await persistence.readOnboardingState(tx, id);
  if (state.owner || state.invitations.some((invitation) => invitation.acceptedAt)) {
    fail("already_joined");
  }
  return state.invitations;
};

export const createOrganization = (
  db: Database,
  input: { requestId: string; name: string; slug: string; email: string },
  actor: Actor,
  invitationKey: Dependencies["invitationKey"],
) =>
  writeScoped(db, { kind: "provision", organizationId: input.requestId }, async (tx) => {
    // Serialize an identical retried request without resending or rotating its invitation.
    const inserted = await persistence.insertOrganization(tx, input);
    if (!inserted) {
      const { organization, invitation: original } = await persistence.readProvisioningRequest(
        tx,
        input.requestId,
      );
      if (!organization) {
        return fail("address_taken");
      }
      if (
        organization.slug !== input.slug ||
        organization.name !== input.name ||
        original?.email !== input.email
      ) {
        return fail("invalid_input");
      }

      return { organizationId: organization.id, invitation: null };
    }

    const invitation = await issueInvitation(
      tx,
      {
        purpose: "provisioning",
        organizationId: input.requestId,
        email: input.email,
      },
      actor,
      invitationKey,
    );
    await recordOrganizationEvent(tx, {
      organizationId: input.requestId,
      actor,
      action: organizationAuditActions.organizationCreated,
      target: { type: "organization", id: input.requestId, name: input.name },
      details: {
        name: input.name,
        slug: input.slug,
        invitationId: invitation.record.id,
      },
    });

    return { organizationId: input.requestId, invitation };
  });

export const renameOrganization = (db: Database, id: string, name: string, actor: Actor) =>
  writeScoped(db, { kind: "provision", organizationId: id }, async (tx) => {
    const before = (await lockOrganization(tx, id)) ?? fail("not_found");
    if (before.name === name) {
      return;
    }
    await persistence.renameOrganization(tx, id, name);
    await recordOrganizationEvent(tx, {
      organizationId: id,
      actor,
      action: organizationAuditActions.organizationRenamed,
      target: { type: "organization", id: id, name: name },
      details: { before: before.name, after: name },
    });
  });

export const replaceInvitation = (
  db: Database,
  id: string,
  actor: Actor,
  email: string,
  invitationKey: Dependencies["invitationKey"],
) =>
  writeScoped(db, { kind: "provision", organizationId: id }, async (tx) => {
    const organization = (await lockOrganization(tx, id)) ?? fail("not_found");
    const previous = await notJoined(tx, id);
    await persistence.revokeProvisioningInvitations(tx, id);
    const invitation = await issueInvitation(
      tx,
      { purpose: "provisioning", organizationId: id, email },
      actor,
      invitationKey,
    );
    await recordOrganizationEvent(tx, {
      organizationId: id,
      actor,
      target: { type: "team_invitation", id: previous[0]?.id ?? invitation.record.id, name: email },
      ...(previous[0]
        ? {
            action: organizationAuditActions.invitationReplaced,
            details: { invitationId: previous[0].id, replacementId: invitation.record.id, email },
          }
        : {
            action: organizationAuditActions.invitationIssued,
            details: { invitationId: invitation.record.id, email },
          }),
    });
    return { organization, invitation };
  });

export const revokeInvitation = (db: Database, id: string, actor: Actor) =>
  writeScoped(db, { kind: "provision", organizationId: id }, async (tx) => {
    if (!(await lockOrganization(tx, id))) {
      fail("not_found");
    }
    const previous = await notJoined(tx, id);
    await persistence.revokeProvisioningInvitations(tx, id);
    for (const invitation of previous) {
      await recordOrganizationEvent(tx, {
        organizationId: id,
        actor,
        action: organizationAuditActions.invitationRevoked,
        target: { type: "team_invitation", id: invitation.id, name: invitation.email },
        details: { invitationId: invitation.id, email: invitation.email },
      });
    }
  });

const prepareAcceptance = async (tx: Transaction, hash: string, emails: string[]) => {
  const initial = (await findInvitation(tx, hash)) ?? fail("not_found");
  if (!(await lockOrganization(tx, initial.organization.id))) {
    fail("not_found");
  }

  const found = (await findInvitation(tx, hash)) ?? fail("not_found");
  if (found.organization.kind === "demo") {
    fail("forbidden");
  }
  const problem = invitationProblem(found.invitation, emails, new Date());
  if (problem) {
    fail(problem);
  }
  if (found.invitation.purpose === "team" && !found.invitation.acceptedAt) {
    await checkTeamIssuer(tx, found.invitation);
  }
  return found;
};

export const acceptInvitation = (
  db: Database,
  hash: string,
  actor: Actor,
  emails: string[],
  name?: string | null,
) => {
  const acceptInvitationTransaction = async (tx: Transaction) => {
    const { invitation, organization } = await prepareAcceptance(tx, hash, emails);
    const user = (await persistence.lockUser(tx, actor.userId)) ?? fail("forbidden");
    if (!user.active) {
      return fail("disabled");
    }

    // The organization lock serializes the first acceptance. The membership read
    // confirms a retry and reports a conflict when this user already belongs.
    const membership = await persistence.findMembership(tx, organization.id, user.id);
    const access = membership ?? invitation;
    const canWorkOnGrants = permits(
      { ...access, userId: user.id, active: user.active },
      "work_on_grants",
      { organizationId: organization.id },
    );
    const canViewTeam = permits({ ...access, userId: user.id, active: user.active }, "read_team", {
      organizationId: organization.id,
    });
    if (invitation.acceptedAt) {
      if (invitation.acceptedBy !== user.id || !membership) {
        return fail("forbidden");
      }
      return { ...organization, canWorkOnGrants, canViewTeam };
    }
    if (membership) {
      return fail("membership_conflict");
    }

    const recorded = await persistence.recordInvitationAcceptance(tx, invitation, actor, name);
    if (!recorded) {
      const current = (await findInvitation(tx, hash))?.invitation;
      fail(current ? (invitationProblem(current, emails, new Date()) ?? "expired") : "not_found");
    }
    return { ...organization, canWorkOnGrants, canViewTeam };
  };

  return writeScoped(db, { kind: "invitation", tokenHash: hash }, acceptInvitationTransaction);
};
