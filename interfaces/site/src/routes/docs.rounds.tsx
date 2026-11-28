import { createFileRoute } from "@tanstack/react-router";

import { docsHead } from "../features/docs/docs-head";
import { DocsLayout } from "../features/docs/docs-layout";
import { RoundGuide } from "../features/docs/round-guide";

export const Route = createFileRoute("/docs/rounds")({
  head: docsHead("rounds"),
  component: () => (
    <DocsLayout page="rounds">
      <RoundGuide />
    </DocsLayout>
  ),
});
