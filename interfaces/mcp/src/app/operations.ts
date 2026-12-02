import type { WorkspaceToolOperations } from "@merit/grantmaking-ai/workspace";
import type { DemoOperations } from "@merit/organizations-ai/demo";

export type McpOperations = WorkspaceToolOperations & { demo: DemoOperations };
