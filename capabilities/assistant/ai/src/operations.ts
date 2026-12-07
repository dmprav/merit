import type {
  ApplicationRecordQueries,
  WorkspaceToolOperations,
} from "@merit/grantmaking-ai/workspace";
import type { Actor } from "@merit/identity";
import type { WorkspaceOperations } from "@merit/organizations-ai";
import type {
  ManagerAssignmentService,
  ReviewerParticipationService,
  ReviewService,
} from "@merit/reviews/api";

export type AssistantWorkspace = Awaited<
  ReturnType<WorkspaceOperations["workspacesPage"]>
>["value"][number];

// oxlint-disable-next-line merit/max-contract-members -- The assistant catalog binds all workspace tools together with the operations it uses for approval previews, evidence, and access checks.
export type AssistantOperations = WorkspaceToolOperations & {
  reviews: ReviewService;
  reviewer: Pick<ReviewerParticipationService, "assignmentAuthority">;
  managerAssignments: Pick<ManagerAssignmentService, "forApplication">;
  applicationRecords: ApplicationRecordQueries;
  readWorkspace(actor: Actor, slug: string): Promise<AssistantWorkspace | null>;
};

export type AssistantContext = { actor: Actor; workspaceSlug: string; ops: AssistantOperations };
