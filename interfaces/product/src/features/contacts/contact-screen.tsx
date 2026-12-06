import { Link, type LinkOptions } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import type { Contact } from "@merit/contacts-web/contracts";

import { AppPage } from "../../app/app-shell";
import { ContactPage } from "./contacts";

/** A contact's page in the workspace, returning to the directory as the person left it. */
export const ContactScreen = ({
  workspaceSlug,
  contact,
  contactsLocation,
}: {
  workspaceSlug: string;
  contact: Contact;
  contactsLocation: LinkOptions;
}) => {
  const { t } = useTranslation("web");

  return (
    <AppPage
      width="full"
      breadcrumb={[
        <Link key="contacts" {...contactsLocation} activeOptions={{ exact: true }}>
          {t("navigation.contacts")}
        </Link>,
        contact.name || contact.email,
      ]}
    >
      <ContactPage key={contact.id} workspaceSlug={workspaceSlug} contact={contact} />
    </AppPage>
  );
};
