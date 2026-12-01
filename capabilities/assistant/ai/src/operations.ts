import type { Actor } from "@merit/auth";
import type { WorkspaceToolOperations } from "@merit/grantmaking-ai/workspace";
import type { WorkspaceOperations } from "@merit/organizations-ai";

export type AssistantWorkspace = Awaited<
  ReturnType<WorkspaceOperations["workspacesPage"]>
>["value"][number];

export type AssistantOperations = WorkspaceToolOperations & {
  readWorkspace(actor: Actor, slug: string): Promise<AssistantWorkspace | null>;
};

export type AssistantContext = { actor: Actor; workspaceSlug: string; ops: AssistantOperations };
