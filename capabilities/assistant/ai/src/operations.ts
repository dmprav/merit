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

export type AssistantOperations = WorkspaceToolOperations & {
  reviews: ReviewService;
  reviewer: Pick<ReviewerParticipationService, "assignmentAuthority">;
  managerAssignments: Pick<ManagerAssignmentService, "forApplication">;
  applicationRecords: ApplicationRecordQueries;
  readWorkspace(actor: Actor, slug: string): Promise<AssistantWorkspace | null>;
};

export type AssistantContext = { actor: Actor; workspaceSlug: string; ops: AssistantOperations };
