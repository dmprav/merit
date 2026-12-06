import { describe, expect, it } from "vite-plus/test";

import { membershipRoles, permits, type OrganizationSubject } from "@merit/access";

import {
  evaluateMemberChange,
  grantsCommitteeReadership,
  invitationProblem,
  revokesReviewAccess,
} from ".";

const owner: OrganizationSubject = {
  userId: "owner",
  organizationId: "foundation",
  active: true,
  administration: "owner",
  role: "member",
};
const admin: OrganizationSubject = { ...owner, userId: "admin", administration: "administrator" };
const manager: OrganizationSubject = {
  ...owner,
  userId: "manager",
  administration: "none",
  role: "program_manager",
};
const grantAccess = { administration: "none", role: "program_manager" } as const;
const adminAccess = { administration: "administrator", role: "member" } as const;

describe("membership decisions", () => {
  it("returns an access refusal without a membership change", () => {
    expect(evaluateMemberChange(manager, admin, grantAccess)).toEqual({ status: "forbidden" });
  });

  it.each([
    {
      change: "demoting an administrator",
      actor: owner,
      target: admin,
      access: grantAccess,
      revoke: true,
    },
    { change: "removing a member", actor: admin, target: manager, access: null, revoke: true },
    {
      change: "appointing an administrator",
      actor: owner,
      target: manager,
      access: adminAccess,
      revoke: false,
    },
    {
      change: "retaining administration",
      actor: owner,
      target: admin,
      access: adminAccess,
      revoke: false,
    },
    {
      change: "changing only grant access",
      actor: admin,
      target: manager,
      access: { administration: "none", role: "member" },
      revoke: false,
    },
  ] as const)(
    "revokes the target's issued invitations when $change: $revoke",
    ({ actor, target, access, revoke }) => {
      expect(evaluateMemberChange(actor, target, access)).toEqual({
        status: "ok",
        value: { access, revokeIssuedInvitations: revoke },
      });
    },
  );

  it("keeps the owner's ownership and issued invitations when they change their own grant access", () => {
    expect(
      evaluateMemberChange(owner, owner, {
        administration: "administrator",
        role: "program_manager",
      }),
    ).toEqual({
      status: "ok",
      value: {
        access: { administration: "owner", role: "program_manager" },
        revokeIssuedInvitations: false,
      },
    });
  });

  it("refuses an administrator changing the owner's grant access", () => {
    expect(evaluateMemberChange(admin, owner, adminAccess)).toEqual({ status: "forbidden" });
  });
});

describe("committee readership in Team", () => {
  it.each([
    ["committee_reader", "committee_reader", false],
    ["reviewer", "committee_reader", true],
    ["member", "committee_reader", true],
    ["committee_reader", "reviewer", false],
    ["committee_reader", null, false],
  ] as const)("changing %s to %s grants committee readership: %s", (before, after, expected) => {
    expect(grantsCommitteeReadership(before, after)).toBe(expected);
  });
});

describe("review access after a membership change", () => {
  const assessingRoles = new Set(
    membershipRoles.filter((role) => permits({ ...manager, role }, "assess_grants", manager)),
  );

  it.each(
    membershipRoles.flatMap((before) =>
      [...membershipRoles, null].map((after) => [before, after] as const),
    ),
  )("changing %s to %s follows the assessment policy", (before, after) => {
    const losesAssessment =
      assessingRoles.has(before) && (after === null || !assessingRoles.has(after));
    expect(revokesReviewAccess(before, after)).toBe(losesAssessment);
  });

  it("revokes review access when a reviewer becomes a member", () => {
    expect(revokesReviewAccess("reviewer", "member")).toBe(true);
  });

  it("keeps a committee reader's assignments when they become a member", () => {
    expect(revokesReviewAccess("committee_reader", "member")).toBe(false);
  });
});

describe("invitation validity", () => {
  const now = new Date("2026-11-09T12:00:00Z");
  const invitation = {
    email: "recipient@example.test",
    acceptedAt: null,
    revokedAt: null,
    expiresAt: new Date("2026-11-10T12:00:00Z"),
  };
  const emails = [invitation.email];

  it("checks verified identity before exposing lifecycle state", () => {
    expect(invitationProblem({ ...invitation, revokedAt: now }, [], now)).toBe("wrong_account");
    expect(invitationProblem({ ...invitation, revokedAt: now }, emails, now)).toBe("revoked");
  });

  it("uses the supplied clock and does not expire an already accepted invitation", () => {
    expect(invitationProblem(invitation, emails, now)).toBeNull();
    expect(invitationProblem(invitation, emails, invitation.expiresAt)).toBe("expired");
    expect(
      invitationProblem({ ...invitation, acceptedAt: now }, emails, invitation.expiresAt),
    ).toBeNull();
    expect(invitationProblem({ ...invitation, acceptedAt: now, revokedAt: now }, emails, now)).toBe(
      "revoked",
    );
  });
});
