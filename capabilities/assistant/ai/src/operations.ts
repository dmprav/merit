import type { Actor } from "@merit/auth";
import type {
  ApplicationRecordOperations,
  WorkspaceToolOperations,
} from "@merit/grantmaking-ai/workspace";
import type { WorkspaceOperations } from "@merit/organizations-ai";

export type AssistantWorkspace = Awaited<
  ReturnType<WorkspaceOperations["workspacesPage"]>
>["value"][number];

export type AssistantOperations = WorkspaceToolOperations & {
  grantmaking: ApplicationRecordOperations;
  readAssignmentAuthority(
    ids: string[],
  ): Promise<{ id: string; status: string; evidenceAvailable: boolean }[]>;
  readWorkspace(actor: Actor, slug: string): Promise<AssistantWorkspace | null>;
};

export type AssistantContext = { actor: Actor; workspaceSlug: string; ops: AssistantOperations };
