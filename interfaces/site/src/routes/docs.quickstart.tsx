import { createFileRoute } from "@tanstack/react-router";

import { docsHead } from "../features/docs/docs-head";
import { DocsLayout } from "../features/docs/docs-layout";
import { QuickstartGuide } from "../features/docs/quickstart-guide";

export const Route = createFileRoute("/docs/quickstart")({
  head: docsHead("quickstart"),
  component: () => (
    <DocsLayout page="quickstart">
      <QuickstartGuide />
    </DocsLayout>
  ),
});
