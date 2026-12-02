import type { Actor } from "@merit/auth";
import type {
  ApplicationRecordOperations,
  WorkspaceToolOperations,
} from "@merit/grantmaking-ai/workspace";
import type { WorkspaceOperations } from "@merit/organizations-ai";
import type { ReviewService } from "@merit/reviews/api";

export type AssistantWorkspace = Awaited<
  ReturnType<WorkspaceOperations["workspacesPage"]>
>["value"][number];

export type AssistantOperations = WorkspaceToolOperations & {
  reviews: ReviewService;
  grantmaking: ApplicationRecordOperations;
  readWorkspace(actor: Actor, slug: string): Promise<AssistantWorkspace | null>;
};

export type AssistantContext = { actor: Actor; workspaceSlug: string; ops: AssistantOperations };
