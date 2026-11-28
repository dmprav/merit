import { createFileRoute } from "@tanstack/react-router";

import { docsHead } from "../features/docs/docs-head";
import { DocsLayout } from "../features/docs/docs-layout";
import { WorkspaceGuide } from "../features/docs/workspace-guide";

export const Route = createFileRoute("/docs/workspaces")({
  head: docsHead("workspaces"),
  component: () => (
    <DocsLayout page="workspaces">
      <WorkspaceGuide />
    </DocsLayout>
  ),
});
