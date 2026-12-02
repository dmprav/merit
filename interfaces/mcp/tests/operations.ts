import { vi } from "vite-plus/test";

import { testWorkspaceOperations } from "@merit/grantmaking-ai/testing/workspace";

import type { McpOperations } from "../src/app/operations";

export const testOperations = (): McpOperations => ({
  ...testWorkspaceOperations(),
  demo: {
    start: vi.fn<McpOperations["demo"]["start"]>(),
  },
});
