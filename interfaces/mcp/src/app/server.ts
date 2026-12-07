import type { McpServer, StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { createMCPServer } from "@tanstack/ai-mcp/server";

import { mcpScopes, type McpActor } from "../contracts";
import type { McpOperations } from "./operations";
import { publication } from "./publication";
import { createMcpCatalog, type McpTool, type McpToolName } from "./tools";

type CaptureToolOutcome = (toolName: string, outcome: string) => void;

// oxlint-disable-next-line merit/max-contract-members -- The request handler assembles the full MCP catalog with one outcome observer for every published tool.
export type McpDependencies = McpOperations & { captureMcpToolFinished?: CaptureToolOutcome };

// The SDK validates arguments before calling the executor. Keep its advertised
// schema and rejection response while observing the same validation result.
const observeInput = <I>(
  schema: StandardSchemaWithJSON<unknown, I>,
  rejected: () => void,
): StandardSchemaWithJSON<unknown, I> => ({
  "~standard": {
    ...schema["~standard"],
    async validate(value, options) {
      const result = await schema["~standard"].validate(value, options);
      if (result.issues?.length) {
        rejected();
      }
      return result;
    },
  },
});

const reportOutcome = (capture: CaptureToolOutcome | undefined, name: string, outcome: string) => {
  try {
    capture?.(name, outcome);
  } catch {
    // Analytics delivery must never change the tool result.
  }
};

export const createWorkspaceServer = (actor: McpActor, operations: McpDependencies) => {
  const catalog = createMcpCatalog(actor, operations);
  return createMCPServer({
    name: "merit-workspace",
    version: "1.0.0",
    // TanStack's standard publication path has no per-tool OAuth challenge.
    // Its setup hook exposes the same bound tools with the SDK's step-up check.
    setup(server) {
      for (const tool of catalog) {
        registerTool(server, actor, tool, operations.captureMcpToolFinished);
      }
    },
  });
};

const registerTool = <Name extends McpToolName>(
  server: McpServer,
  actor: McpActor,
  tool: McpTool<Name>,
  capture: CaptureToolOutcome | undefined,
) => {
  const { scope, annotations } = publication[tool.name];

  const finished = (outcome: string) => reportOutcome(capture, tool.name, outcome);

  server.registerTool(
    tool.name,
    {
      description: tool.description,
      annotations,
      inputSchema: capture
        ? observeInput(tool.inputSchema, () => finished("invalid_input"))
        : tool.inputSchema,
      outputSchema: tool.successSchema,
      scopeChallenge: () => {
        if (actor.scopes.includes(scope)) {
          return undefined;
        }
        finished("insufficient_scope");
        return {
          scopes: [scope, ...mcpScopes.filter((scope) => actor.scopes.includes(scope))],
        };
      },
    },
    async (input) => {
      const result = await tool.executeParsed(input, {
        "mcp.client.id": actor.provenance.clientId,
      });
      finished(result.status);
      return {
        isError: result.status !== "ok",
        structuredContent: result,
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    },
  );
};
