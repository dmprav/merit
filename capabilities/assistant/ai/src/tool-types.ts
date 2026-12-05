import type { z } from "zod";

import type { assistantWorkspaceCatalog, WorkspaceToolName } from "@merit/grantmaking-ai/workspace";

type WorkspaceTool = ReturnType<typeof assistantWorkspaceCatalog>[number];

type Definitions = { [Tool in WorkspaceTool as Tool["name"]]: Tool };

export type ToolInput<Name extends WorkspaceToolName> = z.output<Definitions[Name]["inputSchema"]>;

export type ToolSuccess<Name extends WorkspaceToolName> = z.output<
  Definitions[Name]["successSchema"]
>;

export type ToolResult<Name extends WorkspaceToolName> = Awaited<
  ReturnType<Definitions[Name]["executeParsed"]>
>;
