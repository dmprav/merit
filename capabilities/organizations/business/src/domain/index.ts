import { evaluateMemberAccess, type OrganizationSubject } from "@merit/access";

export type WorkspaceChange = {
  workspaceId: string;
  workspaceKind: "standard" | "demo";
  surface: "web" | "mcp";
  /** The application the change belongs to, when the outcome is counted per application. */
  applicationId?: string;
  /** For a repeatable action: the state of the latest earlier run when this one saved. */
  prior?: "none" | "current" | "outdated" | "unknown";
};

export type WorkspaceChangeObserver = (change: WorkspaceChange) => void;

export const revokesIssuedInvitations = (
  before: OrganizationSubject["administration"],
  after: OrganizationSubject["administration"] | null,
) => after === null || (before === "administrator" && after === "none");

export const revokesReviewAccess = (
  before: OrganizationSubject["role"],
  after: OrganizationSubject["role"] | null,
) =>
  (before === "reviewer" || before === "program_manager") &&
  after !== "reviewer" &&
  after !== "program_manager";

type MemberChange = Parameters<typeof evaluateMemberAccess>;

/** Team keeps a committee reader's existing role but cannot grant it to anyone else. */
export const evaluateMemberChange = (
  actor: MemberChange[0],
  target: MemberChange[1] & Pick<OrganizationSubject, "role">,
  change: MemberChange[2],
) => {
  if (change?.role === "committee_reader" && target.role !== "committee_reader") {
    return { status: "invalid_input" as const };
  }
  const decision = evaluateMemberAccess(actor, target, change);
  if (decision.status !== "ok") {
    return decision;
  }

  return {
    status: "ok" as const,
    value: {
      access: decision.value,
      revokeIssuedInvitations: revokesIssuedInvitations(
        target.administration,
        decision.value?.administration ?? null,
      ),
    },
  };
};

export const invitationProblem = (
  invitation: { email: string; acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date },
  verifiedEmails: readonly string[],
  now: Date,
): "wrong_account" | "revoked" | "expired" | null => {
  if (!verifiedEmails.includes(invitation.email)) {
    return "wrong_account";
  }
  if (invitation.revokedAt) {
    return "revoked";
  }
  if (!invitation.acceptedAt && invitation.expiresAt <= now) {
    return "expired";
  }

  return null;
};
