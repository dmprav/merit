import { evaluateMemberAccess, permits, type OrganizationSubject } from "@merit/access";
import type { Provenance } from "@merit/identity";

export * from "./audit-actions";
export {
  providerAdmissionLimits,
  type ProviderAdmissionBlock,
  type ProviderAdmissionRefusal,
} from "./provider-admission";

export type WorkspaceChange = {
  workspaceId: string;
  workspaceKind: "standard" | "demo";
  surface: Provenance["interface"];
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

const canAssessGrants = (role: OrganizationSubject["role"]) => {
  const organizationId = "workspace";
  return permits(
    { userId: "member", organizationId, active: true, administration: "none", role },
    "assess_grants",
    { organizationId },
  );
};

export const revokesReviewAccess = (
  before: OrganizationSubject["role"],
  after: OrganizationSubject["role"] | null,
) => canAssessGrants(before) && (after === null || !canAssessGrants(after));

/** Team keeps a committee reader's existing role but cannot grant it to anyone else. */
export const grantsCommitteeReadership = (
  before: OrganizationSubject["role"],
  after: OrganizationSubject["role"] | null,
) => after === "committee_reader" && before !== "committee_reader";

export const evaluateMemberChange = (...args: Parameters<typeof evaluateMemberAccess>) => {
  const decision = evaluateMemberAccess(...args);
  if (decision.status !== "ok") {
    return decision;
  }

  return {
    status: "ok" as const,
    value: {
      access: decision.value,
      revokeIssuedInvitations: revokesIssuedInvitations(
        args[1].administration,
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
