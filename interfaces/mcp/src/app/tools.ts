import { z } from "zod";

import type { defineActorTool } from "@merit/ai";
import { workspaceCatalog, type WorkspaceToolName } from "@merit/grantmaking-ai/workspace";
import { createDemoTools } from "@merit/organizations-ai/demo";
import { createAiReviewRunTools } from "@merit/reviews-ai/manager";

import type { McpActor } from "../contracts";
import type { McpOperations } from "./operations";
import { publication } from "./publication";

export type McpToolName =
  | WorkspaceToolName
  | ReturnType<typeof createAiReviewRunTools>[number]["name"]
  | "start_demo";

type WorkspaceListing = Extract<
  ReturnType<typeof workspaceCatalog>[number],
  { name: "list_workspaces" }
>;

const withClientScopes = (tool: WorkspaceListing, scopes: readonly string[]) => {
  const successSchema = tool.successSchema.extend({
    grantedScopes: z.array(z.string()).optional(),
  });

  const execute = async (input: unknown) => {
    const result = await tool.execute(input);
    return result.status === "ok" ? { ...result, grantedScopes: [...scopes] } : result;
  };

  return {
    ...tool,
    successSchema,
    outputSchema: z.union([
      successSchema,
      tool.outputSchema.refine((result) => result.status !== "ok"),
    ]),
    execute,
  };
};

export const createMcpCatalog = (actor: McpActor, ops: McpOperations, origin: string) =>
  [
    ...workspaceCatalog(actor, ops, origin),
    ...createAiReviewRunTools(actor, ops.reviews),
    ...createDemoTools(actor, ops.demo, ops.organizations.workspaceHomeUrl),
  ].map((definition) => {
    const { scope, annotations } = publication[definition.name];
    const tool: ReturnType<typeof defineActorTool> =
      definition.name === "list_workspaces"
        ? withClientScopes(definition, actor.scopes)
        : definition;
    return { ...tool, scope, metadata: { annotations } };
  });
