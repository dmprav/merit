import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { AppPage } from "../../../../app/app-shell";
import { webTranslator } from "../../../../app/messages";
import { WorkspaceStatusPage } from "../../../../app/workspace-status-page";
import { ContactsDirectory } from "../../../../features/contacts/contacts";
import {
  contactsSearch,
  type ContactsSearch,
} from "../../../../features/contacts/contracts/contacts-location";
import { contactsOptions } from "../../../../features/contacts/data/queries";

const ContactsPage = () => {
  const { t } = useTranslation("contacts");
  const { workspaceSlug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data } = useSuspenseQuery(contactsOptions(workspaceSlug));
  if (data.status !== "ok") {
    return <WorkspaceStatusPage resource="contacts" status={data.status} />;
  }

  const changeSearch = (next: ContactsSearch) =>
    void navigate({
      search: (current) => contactsSearch({ ...current, ...next }),
      replace: true,
      resetScroll: false,
    });

  return (
    <AppPage width="full" breadcrumb={[t("contacts")]}>
      <ContactsDirectory
        workspaceSlug={workspaceSlug}
        contacts={data.contacts}
        search={search.q ?? ""}
        archived={search.archived ?? false}
        onSearchChange={(q) => changeSearch({ q })}
        onArchivedChange={(archived) => changeSearch({ archived })}
      />
    </AppPage>
  );
};

export const Route = createFileRoute("/_product/app/$workspaceSlug/contacts/")({
  staticData: { restoreScrollByUrl: true },
  validateSearch: contactsSearch,
  loader: ({ params, context }) =>
    context.queryClient.fetchQuery(contactsOptions(params.workspaceSlug)),
  staleTime: 0,
  gcTime: 0,
  headers: () => ({ "Cache-Control": "private, no-store" }),
  head: ({ match: { context } }) => {
    const t = webTranslator(context.locale);
    return { meta: [{ title: t("common:pageTitle", { title: t("contacts:contacts") }) }] };
  },
  pendingComponent: () => <WorkspaceStatusPage resource="contacts" status="loading" />,
  errorComponent: () => <WorkspaceStatusPage resource="contacts" status="unavailable" />,
  component: ContactsPage,
});
