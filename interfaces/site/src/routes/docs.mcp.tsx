import { createFileRoute } from "@tanstack/react-router";

import { docsHead } from "../features/docs/docs-head";
import { DocsLayout } from "../features/docs/docs-layout";
import { McpGuide } from "../features/docs/mcp-guide";

export const Route = createFileRoute("/docs/mcp")({
  head: docsHead("mcp"),
  component: () => (
    <DocsLayout page="mcp">
      <McpGuide />
    </DocsLayout>
  ),
});
