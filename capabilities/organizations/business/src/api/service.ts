import type { z } from "zod";

import type { Actor } from "@merit/identity";

import type {
  accessRequestInput,
  createOrganizationInput,
  renameOrganizationInput,
  replaceInvitationInput,
  inviteMemberInput,
  teamInvitationInput,
  memberInput,
  changeMemberInput,
  MemberChange,
  RequestAccessResult,
} from "./commands";
import type { organizationIdInput, invitationTokenInput, teamInput } from "./identifiers";
import type {
  workspacePageInput,
  accessRequestPageInput,
  AccessRequestPage,
  teamPageInput,
  teamHistoryInput,
  invitationPageInput,
  teamEventInput,
  OrganizationSummary,
  OrganizationDetails,
  InvitationDetails,
  Workspace,
  Team,
  TeamOverview,
  MemberPage,
  InvitationPage,
  TeamHistoryPage,
  TeamEventContent,
} from "./queries";
import type { Organization, AccessRequest } from "./records";
import type { Result } from "./result";

export interface AccessRequestService {
  requestAccess: (input: z.input<typeof accessRequestInput>) => Promise<RequestAccessResult>;
}

export interface OperatorAccessRequestService {
  accessRequests: (
    actor: Actor,
    input?: z.input<typeof accessRequestPageInput>,
  ) => Promise<Result<AccessRequestPage>>;
  reviewAccessRequest: (
    actor: Actor,
    input: z.input<typeof accessRequestInput>,
  ) => Promise<Result<AccessRequest>>;
}

export interface OperatorOrganizationService {
  canAdminister: (actor: Actor) => Promise<boolean>;
  list: (
    actor: Actor,
  ) => Promise<{ status: "forbidden" } | { status: "ok"; value: OrganizationSummary[] }>;
  read: (
    actor: Actor,
    input: z.input<typeof organizationIdInput>,
  ) => Promise<Result<OrganizationDetails>>;
  create: (
    actor: Actor,
    input: z.input<typeof createOrganizationInput>,
  ) => Promise<Result<{ organizationId: string }>>;
  rename: (actor: Actor, input: z.input<typeof renameOrganizationInput>) => Promise<Result<null>>;
  invite: (actor: Actor, input: z.input<typeof replaceInvitationInput>) => Promise<Result<null>>;
  revoke: (actor: Actor, input: z.input<typeof organizationIdInput>) => Promise<Result<null>>;
}

export interface InvitationAcceptanceService {
  invitation: (
    actor: Actor,
    input: z.input<typeof invitationTokenInput>,
  ) => Promise<Result<InvitationDetails>>;
  accept: (
    actor: Actor,
    input: z.input<typeof invitationTokenInput>,
  ) => Promise<Result<Organization & { canWorkOnGrants: boolean; canViewTeam: boolean }>>;
}

export interface TeamService {
  teamOverview: (actor: Actor, input: z.input<typeof teamInput>) => Promise<Result<TeamOverview>>;
  membersPage: (actor: Actor, input: z.input<typeof teamPageInput>) => Promise<Result<MemberPage>>;
  invitationsPage: (
    actor: Actor,
    input: z.input<typeof invitationPageInput>,
  ) => Promise<Result<InvitationPage>>;
  teamHistoryPage: (
    actor: Actor,
    input: z.input<typeof teamHistoryInput>,
  ) => Promise<Result<TeamHistoryPage>>;
  teamEvent: (
    actor: Actor,
    input: z.input<typeof teamEventInput>,
  ) => Promise<Result<TeamEventContent>>;
  team: (actor: Actor, input: z.input<typeof teamInput>) => Promise<Result<Team>>;
  inviteMember: (
    actor: Actor,
    input: z.input<typeof inviteMemberInput>,
  ) => Promise<Result<{ invitationId: string }>>;
  resendMemberInvitation: (
    actor: Actor,
    input: z.input<typeof teamInvitationInput>,
  ) => Promise<Result<{ invitationId: string; replacesInvitationId: string }>>;
  revokeMemberInvitation: (
    actor: Actor,
    input: z.input<typeof teamInvitationInput>,
  ) => Promise<Result<{ invitationId: string }>>;
  changeMember: (
    actor: Actor,
    input: z.input<typeof changeMemberInput>,
  ) => Promise<Result<MemberChange>>;
  removeMember: (actor: Actor, input: z.input<typeof memberInput>) => Promise<Result<MemberChange>>;
}

export interface WorkspaceDiscoveryService {
  readWorkspace: (actor: Actor, slug?: string) => Promise<Workspace | null>;
  workspacesPage: (
    actor: Actor,
    input: z.input<typeof workspacePageInput>,
  ) => Promise<{ status: "ok"; value: Workspace[]; nextCursor: string | null }>;
  workspaces: (actor: Actor) => Promise<{ status: "ok"; value: Workspace[] }>;
}
