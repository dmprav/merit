import { createFileRoute } from "@tanstack/react-router";

import { docsHead } from "../features/docs/docs-head";
import { DocsLayout } from "../features/docs/docs-layout";
import { RecommendationGuide } from "../features/docs/recommendation-guide";

export const Route = createFileRoute("/docs/recommendations")({
  head: docsHead("recommendations"),
  component: () => (
    <DocsLayout page="recommendations">
      <RecommendationGuide />
    </DocsLayout>
  ),
});
