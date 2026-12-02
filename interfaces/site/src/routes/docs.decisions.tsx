import { createFileRoute } from "@tanstack/react-router";

import { DecisionGuide } from "../features/docs/decision-guide";
import { docsHead } from "../features/docs/docs-head";
import { DocsLayout } from "../features/docs/docs-layout";

export const Route = createFileRoute("/docs/decisions")({
  head: docsHead("decisions"),
  component: () => (
    <DocsLayout page="decisions">
      <DecisionGuide />
    </DocsLayout>
  ),
});
