import type { RequestServerFn } from "@tanstack/react-start";

import type { ApplicationsService } from "@merit/applications/api";
import type { ContactService } from "@merit/contacts/api";
import type { DecisionsService } from "@merit/decisions/api";
import type {
  GrantmakingPageQueries,
  GrantmakingQueries,
  NavigationService,
  RoundClosureService,
} from "@merit/grantmaking/api";
import type { Identity } from "@merit/identity";
import type {
  AccessRequestService,
  InvitationAcceptanceService,
  OperatorAccessRequestService,
  OperatorOrganizationService,
  TeamService,
  WorkspaceDiscoveryService,
} from "@merit/organizations/api";
import type { DemoServices } from "@merit/product/context";
import type { RecommendationsService } from "@merit/recommendations/api";
import type {
  ManagerAssignmentService,
  ReviewerParticipationService,
  ReviewService,
} from "@merit/reviews/api";
import type { RoundsService } from "@merit/rounds/api";

export interface ApplicationRequestContext {
  applicationPdfs: (request: Request, workspaceSlug: string) => Promise<Response>;
  assistant: (request: Request, workspaceSlug: string) => Promise<Response>;
  navigation: NavigationService;
  reviewer: Pick<
    ReviewerParticipationService,
    "list" | "read" | "respond" | "saveDraft" | "submit"
  >;
  managerAssignments: Pick<
    ManagerAssignmentService,
    "history" | "forApplication" | "invite" | "manage"
  >;
  demo: DemoServices;
  secureCookies: boolean;
  currentIdentity: () => Promise<Identity>;
  rounds: RoundsService;
  applications: ApplicationsService;
  reviews: ReviewService;
  recommendations: RecommendationsService;
  decisions: DecisionsService;
  contacts: ContactService;
  grantmakingPages: GrantmakingPageQueries;
  grantmaking: Pick<
    GrantmakingQueries,
    "listContactApplications" | "listWorkspaceActivity" | "searchWorkspace"
  >;
  roundClosure: RoundClosureService;
  accessRequests: AccessRequestService;
  operatorAccessRequests: OperatorAccessRequestService;
  operatorOrganizations: OperatorOrganizationService;
  invitationAcceptance: InvitationAcceptanceService;
  workspaceDiscovery: Pick<WorkspaceDiscoveryService, "readWorkspace" | "workspaces">;
  team: Pick<
    TeamService,
    | "team"
    | "inviteMember"
    | "resendMemberInvitation"
    | "revokeMemberInvitation"
    | "changeMember"
    | "removeMember"
  >;
}

declare module "@tanstack/react-start" {
  interface Register {
    server: {
      requestContext: ApplicationRequestContext & {
        nonce?: string;
        appOrigin?: string;
        authenticateWeb?: RequestServerFn<Register, undefined, unknown>;
      };
    };
  }
}
