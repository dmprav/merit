import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { publicIdSchema } from "@merit/public-id";

import { grantWorkPageHead } from "../../../../app/messages";
import { WorkspaceStatusPage } from "../../../../app/workspace-status-page";
import { ContactScreen } from "../../../../features/contacts/contact-screen";
import {
  contactsLocation,
  contactsSearch,
  type ContactsSearch,
} from "../../../../features/contacts/contracts/contacts-location";
import { contactOptions } from "../../../../features/contacts/data/queries";

const ContactRoutePage = () => {
  const { workspaceSlug, contactPublicId } = Route.useParams();
  const search = Route.useSearch();
  // A malformed address is unavailable without asking the server.
  const publicId = publicIdSchema.safeParse(contactPublicId);
  if (!publicId.success) {
    return <WorkspaceStatusPage resource="contact" status="not_found" />;
  }

  return <ContactRead workspaceSlug={workspaceSlug} publicId={publicId.data} search={search} />;
};

const ContactRead = ({
  workspaceSlug,
  publicId,
  search,
}: {
  workspaceSlug: string;
  publicId: string;
  search: ContactsSearch;
}) => {
  const { data } = useSuspenseQuery(contactOptions(workspaceSlug, publicId));
  if (data.status !== "ok") {
    return <WorkspaceStatusPage resource="contact" status={data.status} />;
  }

  return (
    <ContactScreen
      workspaceSlug={workspaceSlug}
      contact={data.contact}
      contactsLocation={contactsLocation(workspaceSlug, search)}
    />
  );
};

export const Route = createFileRoute("/_product/app/$workspaceSlug/contacts/$contactPublicId")({
  validateSearch: contactsSearch,
  loader: async ({ params, context }) => {
    const publicId = publicIdSchema.safeParse(params.contactPublicId);
    if (!publicId.success) {
      return { title: undefined };
    }

    const page = await context.queryClient.fetchQuery(
      contactOptions(params.workspaceSlug, publicId.data),
    );
    return { title: page.status === "ok" ? page.contact.name || page.contact.email : undefined };
  },
  staleTime: 0,
  gcTime: 0,
  headers: () => ({ "Cache-Control": "private, no-store" }),
  head: ({ loaderData, match: { context } }) =>
    grantWorkPageHead(context.locale, { title: loaderData?.title, fallback: "page.contact" }),
  component: ContactRoutePage,
  pendingComponent: () => <WorkspaceStatusPage resource="contact" status="loading" />,
  errorComponent: () => <WorkspaceStatusPage resource="contact" status="unavailable" />,
});
