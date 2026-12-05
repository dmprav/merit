import type { OrganizationSubject } from "@merit/access";
import { recordAuditEvent } from "@merit/audit/server/record";
import type { Transaction } from "@merit/db";
import { actorProvenance, type Actor } from "@merit/identity";

import type { organizationAuditActions } from "../../../domain/index";
import type { Invitation } from "./invitations";

type Actions = typeof organizationAuditActions;

type Access = Pick<Invitation, "role" | "administration">;

type Event<Action, Target, Details> = {
  action: Action;
  target: { type: Target; id: string; name: string | null };
  details: Details;
};

type OrganizationEvent =
  | Event<
      Actions["assistantConsentGranted"] | Actions["assistantConsentRevoked"],
      "organization",
      { scope: "merit_ai" }
    >
  | Event<
      Actions["organizationCreated"],
      "organization",
      { name: string; slug: string; invitationId: string }
    >
  | Event<Actions["organizationRenamed"], "organization", { before: string; after: string }>
  | Event<
      Actions["invitationIssued"],
      "team_invitation",
      { invitationId: string; email: string } & Partial<Access>
    >
  | Event<
      Actions["invitationReplaced"],
      "team_invitation",
      { invitationId: string; replacementId: string; email: string }
    >
  | Event<Actions["invitationRevoked"], "team_invitation", { invitationId: string; email: string }>
  | Event<
      Actions["invitationAccepted"],
      "team_invitation",
      { invitationId: string; email: string } & Access
    >
  | Event<
      Actions["accessChanged"] | Actions["memberRemoved"],
      "membership",
      {
        userId: string;
        targetName: string | null;
        before: Pick<OrganizationSubject, "role" | "administration">;
        after: Pick<OrganizationSubject, "role" | "administration"> | null;
        revokedInvitationIds: string[];
      }
    >;

export const recordOrganizationEvent = (
  tx: Transaction,
  input: OrganizationEvent & { organizationId: string; actor: Actor },
) =>
  recordAuditEvent(tx, {
    ...input,
    actor: { userId: input.actor.userId, provenance: actorProvenance(input.actor) },
    target: { ...input.target, name: input.target.name ?? undefined, revision: null },
  });
