/** Audit action names Organizations records. Stored events keep their names, so a value
 * never changes once released. */
export const organizationAuditActions = {
  assistantConsentGranted: "assistant_consent.granted",
  assistantConsentRevoked: "assistant_consent.revoked",
  organizationCreated: "organization.created",
  organizationRenamed: "organization.renamed",
  invitationIssued: "team_invitation.issued",
  invitationReplaced: "team_invitation.replaced",
  invitationRevoked: "team_invitation.revoked",
  invitationAccepted: "team_invitation.accepted",
  accessChanged: "membership.access_changed",
  memberRemoved: "membership.removed",
} as const;

export type OrganizationAuditAction =
  (typeof organizationAuditActions)[keyof typeof organizationAuditActions];
