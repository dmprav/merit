import { createFileRoute } from "@tanstack/react-router";

import { ApplicationGuide } from "../features/docs/application-guide";
import { docsHead } from "../features/docs/docs-head";
import { DocsLayout } from "../features/docs/docs-layout";

export const Route = createFileRoute("/docs/applications")({
  head: docsHead("applications"),
  component: () => (
    <DocsLayout page="applications">
      <ApplicationGuide />
    </DocsLayout>
  ),
});
