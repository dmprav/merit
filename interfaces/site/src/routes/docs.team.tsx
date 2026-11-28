import { createFileRoute } from "@tanstack/react-router";

import { docsHead } from "../features/docs/docs-head";
import { DocsLayout } from "../features/docs/docs-layout";
import { TeamGuide } from "../features/docs/team-guide";

export const Route = createFileRoute("/docs/team")({
  head: docsHead("team"),
  component: () => (
    <DocsLayout page="team">
      <TeamGuide />
    </DocsLayout>
  ),
});
