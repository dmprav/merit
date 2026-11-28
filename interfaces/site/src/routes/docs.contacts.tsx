import { createFileRoute } from "@tanstack/react-router";

import { ContactGuide } from "../features/docs/contact-guide";
import { docsHead } from "../features/docs/docs-head";
import { DocsLayout } from "../features/docs/docs-layout";

export const Route = createFileRoute("/docs/contacts")({
  head: docsHead("contacts"),
  component: () => (
    <DocsLayout page="contacts">
      <ContactGuide />
    </DocsLayout>
  ),
});
