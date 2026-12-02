import { z } from "zod";

import { workspaceCatalog } from "@merit/grantmaking-ai/workspace";
import { createDemoTools } from "@merit/organizations-ai/demo";
import { createAiReviewRunTools } from "@merit/reviews-ai/manager";

import type { McpActor } from "../contracts";
import type { McpOperations } from "./operations";

type PublishedTool =
  | ReturnType<typeof workspaceCatalog>[number]
  | ReturnType<typeof createAiReviewRunTools>[number]
  | ReturnType<typeof createDemoTools>[number];

export type McpToolName = PublishedTool["name"];

type WorkspaceListing = Extract<PublishedTool, { name: "list_workspaces" }>;

const withClientScopes = (tool: WorkspaceListing, scopes: readonly string[]) => {
  const successSchema = tool.successSchema.extend({
    grantedScopes: z.array(z.string()).optional(),
  });

  return {
    ...tool,
    successSchema,
    executeParsed: async (...args: Parameters<typeof tool.executeParsed>) => {
      const result = await tool.executeParsed(...args);
      return result.status === "ok" ? { ...result, grantedScopes: [...scopes] } : result;
    },
  };
};

type ToolInputs = { [Tool in PublishedTool as Tool["name"]]: z.output<Tool["inputSchema"]> };

// Keep the SDK callback paired with its own schema as heterogeneous tools are registered.
export type McpTool<Name extends McpToolName> = {
  [K in Name]: {
    name: K;
    description: string;
    inputSchema: z.ZodType<ToolInputs[K]>;
    successSchema: z.ZodType<{ status: "ok" }>;
    executeParsed: (
      input: ToolInputs[K],
      attributes: { "mcp.client.id": string },
    ) => Promise<{ status: string }>;
  };
}[Name];

const forMcp = <Name extends McpToolName>({
  name,
  description,
  inputSchema,
  successSchema,
  executeParsed,
}: McpTool<Name>): McpTool<Name> => ({
  name,
  description,
  inputSchema,
  successSchema,
  executeParsed,
});

export const createMcpCatalog = (actor: McpActor, ops: McpOperations) =>
  [
    ...workspaceCatalog(actor, ops),
    ...createAiReviewRunTools(actor, ops.reviews),
    ...createDemoTools(actor, ops.demo, ops.organizations.workspaceHomeUrl),
  ].map((tool) =>
    forMcp(tool.name === "list_workspaces" ? withClientScopes(tool, actor.scopes) : tool),
  );
