import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";

import { appUsers } from "@merit/auth/schema";
import type { Transaction } from "@merit/db";
import { type Actor } from "@merit/identity";

import { organizationAuditActions } from "../../../domain/index";
import { memberships, organizations } from "../membership-schema";
import { invitations, readableInvitation } from "../schema";
import { recordOrganizationEvent } from "./audit-events";

export const insertOrganization = async (
  tx: Transaction,
  input: { requestId: string; name: string; slug: string },
) => {
  // RETURNING raises a row-security error when the conflicting row is a hidden
  // demo. A conflict then reports zero rows, and the caller treats an invisible id as taken.
  const result = await tx
    .insert(organizations)
    .values({ id: input.requestId, name: input.name, slug: input.slug })
    .onConflictDoNothing();
  return (result.rowCount ?? 0) > 0;
};

export const readProvisioningRequest = async (tx: Transaction, id: string) => {
  const [organization] = await tx.select().from(organizations).where(eq(organizations.id, id));
  const [invitation] = await tx
    .select(readableInvitation)
    .from(invitations)
    .where(and(eq(invitations.organizationId, id), eq(invitations.purpose, "provisioning")))
    .orderBy(invitations.createdAt)
    .limit(1);

  return { organization, invitation };
};

export const readOnboardingState = async (tx: Transaction, id: string) => {
  const [owner] = await tx
    .select({ id: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.organizationId, id), eq(memberships.administration, "owner")));
  const invites = await tx
    .select(readableInvitation)
    .from(invitations)
    .where(
      and(
        eq(invitations.organizationId, id),
        eq(invitations.purpose, "provisioning"),
        isNull(invitations.revokedAt),
      ),
    );

  return { owner, invitations: invites };
};

export const renameOrganization = (tx: Transaction, id: string, name: string) =>
  tx.update(organizations).set({ name }).where(eq(organizations.id, id));

export const revokeProvisioningInvitations = (tx: Transaction, id: string) =>
  tx
    .update(invitations)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(invitations.organizationId, id),
        eq(invitations.purpose, "provisioning"),
        isNull(invitations.revokedAt),
        isNull(invitations.acceptedAt),
      ),
    );

/** A sent invitation stays sent: a late failure, such as a retried activity, cannot overwrite it. */
export const recordDelivery = (db: Transaction, id: string, delivery: "sent" | "failed") =>
  db
    .update(invitations)
    .set({ delivery })
    .where(
      and(
        eq(invitations.id, id),
        isNull(invitations.revokedAt),
        isNull(invitations.acceptedAt),
        delivery === "failed" ? ne(invitations.delivery, "sent") : undefined,
      ),
    );

export const lockUser = async (tx: Transaction, actor: string) => {
  const [user] = await tx.select().from(appUsers).where(eq(appUsers.id, actor)).for("update");
  return user;
};

/** Acceptance reads the membership. A live token cannot update membership rows. */
export const findMembership = async (tx: Transaction, organizationId: string, userId: string) => {
  const [membership] = await tx
    .select()
    .from(memberships)
    .where(and(eq(memberships.organizationId, organizationId), eq(memberships.userId, userId)));
  return membership;
};

export const recordInvitationAcceptance = async (
  tx: Transaction,
  invitation: Pick<
    typeof invitations.$inferSelect,
    "id" | "organizationId" | "role" | "administration" | "email"
  >,
  actor: Actor,
  name?: string | null,
) => {
  const userId = actor.userId;
  if (name) {
    await tx.update(appUsers).set({ name }).where(eq(appUsers.id, userId));
  }
  // The token may expire while acquiring the user lock. Evaluate liveness in
  // the insert itself so it uses the same statement clock as the membership policy.
  const membership = await tx.execute(sql`
    INSERT INTO ${memberships} (organization_id, user_id, role, administration, email)
    SELECT ${invitations.organizationId}, ${userId}, ${invitations.role},
           ${invitations.administration}, ${invitations.email}
    FROM ${invitations}
    WHERE ${invitations.id} = ${invitation.id}
      AND ${invitations.expiresAt} > statement_timestamp()
      AND ${invitations.acceptedAt} IS NULL AND ${invitations.revokedAt} IS NULL
  `);
  if (membership.rowCount !== 1) {
    return false;
  }
  const accepted = await tx
    .update(invitations)
    .set({ acceptedAt: new Date(), acceptedBy: userId })
    .where(
      and(eq(invitations.id, invitation.id), gt(invitations.expiresAt, sql`statement_timestamp()`)),
    );
  // The live-token check is the statement clock, so it can move after the membership insert.
  // The predicate keeps an expired row out of the update, which would otherwise fail its policy.
  if (accepted.rowCount !== 1) {
    return false;
  }
  await recordOrganizationEvent(tx, {
    organizationId: invitation.organizationId,
    actor,
    action: organizationAuditActions.invitationAccepted,
    target: { type: "team_invitation", id: invitation.id, name: invitation.email },
    details: {
      invitationId: invitation.id,
      email: invitation.email,
      role: invitation.role,
      administration: invitation.administration,
    },
  });
  return true;
};
