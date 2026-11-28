import { createFileRoute } from "@tanstack/react-router";

import { docsHead } from "../features/docs/docs-head";
import { DocsLayout } from "../features/docs/docs-layout";
import { ReviewerGuide } from "../features/docs/reviewer-guide";

export const Route = createFileRoute("/docs/reviews")({
  head: docsHead("reviews"),
  component: () => (
    <DocsLayout page="reviews">
      <ReviewerGuide />
    </DocsLayout>
  ),
});
