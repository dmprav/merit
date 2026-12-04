import type {
  ApplicationRecordOperations,
  WorkspaceToolOperations,
} from "@merit/grantmaking-ai/workspace";
import type { Actor } from "@merit/identity";
import type { WorkspaceOperations } from "@merit/organizations-ai";
import type { ReviewerService, ReviewService } from "@merit/reviews/api";

export type AssistantWorkspace = Awaited<
  ReturnType<WorkspaceOperations["workspacesPage"]>
>["value"][number];

export type AssistantOperations = WorkspaceToolOperations & {
  reviews: ReviewService;
  reviewer: Pick<ReviewerService, "forApplication" | "assignmentAuthority">;
  grantmaking: ApplicationRecordOperations;
  readWorkspace(actor: Actor, slug: string): Promise<AssistantWorkspace | null>;
};

export type AssistantContext = { actor: Actor; workspaceSlug: string; ops: AssistantOperations };
