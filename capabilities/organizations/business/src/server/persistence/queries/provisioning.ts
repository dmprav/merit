import { and, eq, isNull, desc, sql } from "drizzle-orm";

import { appUsers } from "@merit/auth/schema";
import type { Database } from "@merit/db";

import { memberships, organizations } from "../membership-schema";
import { invitations } from "../schema";

const ownerMembership = and(
  eq(memberships.organizationId, organizations.id),
  eq(memberships.administration, "owner"),
);

const organizationQuery = (db: Database) =>
  db
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      hasOwner: sql<boolean>`${memberships.userId} IS NOT NULL`,
    })
    .from(organizations)
    .leftJoin(memberships, ownerMembership);

export const listOrganizations = async (db: Database) => {
  const currentInvitation = db
    .select({
      email: invitations.email,
      acceptedAt: invitations.acceptedAt,
      expiresAt: invitations.expiresAt,
      delivery: invitations.delivery,
    })
    .from(invitations)
    .where(
      and(
        eq(invitations.organizationId, organizations.id),
        eq(invitations.purpose, "provisioning"),
        isNull(invitations.revokedAt),
      ),
    )
    .orderBy(
      desc(isNull(invitations.acceptedAt)),
      desc(invitations.createdAt),
      desc(invitations.id),
    )
    .limit(1)
    .as("current_invitation");
  const rows = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      hasOwner: sql<boolean>`${memberships.userId} IS NOT NULL`,
      email: currentInvitation.email,
      acceptedAt: currentInvitation.acceptedAt,
      expiresAt: currentInvitation.expiresAt,
      delivery: currentInvitation.delivery,
    })
    .from(organizations)
    .leftJoin(memberships, ownerMembership)
    .leftJoinLateral(currentInvitation, sql`true`)
    // The directory policy also requires kind = 'standard'. Repeating it here lets
    // the planner use organizations_standard_name_idx; the policy's other branches
    // otherwise hide that predicate.
    .where(eq(organizations.kind, "standard"))
    .orderBy(organizations.name, organizations.id);

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    hasOwner: row.hasOwner,
    invitation:
      row.email !== null && row.expiresAt !== null && row.delivery !== null
        ? {
            organizationId: row.id,
            email: row.email,
            acceptedAt: row.acceptedAt,
            expiresAt: row.expiresAt,
            delivery: row.delivery,
          }
        : null,
  }));
};

export const readOrganization = async (db: Database, id: string) => {
  const [row] = await organizationQuery(db).where(eq(organizations.id, id));
  if (!row) {
    return null;
  }

  const invites = await db
    .select({
      id: invitations.id,
      email: invitations.email,
      createdAt: invitations.createdAt,
      expiresAt: invitations.expiresAt,
      acceptedAt: invitations.acceptedAt,
      revokedAt: invitations.revokedAt,
      delivery: invitations.delivery,
    })
    .from(invitations)
    .where(and(eq(invitations.organizationId, id), eq(invitations.purpose, "provisioning")))
    .orderBy(
      desc(isNull(invitations.revokedAt)),
      desc(isNull(invitations.acceptedAt)),
      desc(invitations.createdAt),
      desc(invitations.id),
    )
    .limit(1);
  const owners = await db
    .select({ name: appUsers.name })
    .from(memberships)
    .innerJoin(appUsers, eq(appUsers.id, memberships.userId))
    .where(and(eq(memberships.organizationId, id), eq(memberships.administration, "owner")));

  return { ...row, owner: owners.at(0) ?? null, invitation: invites.at(0) ?? null };
};
