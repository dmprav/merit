import { Link, type LinkOptions } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { ContactPage } from "@merit/contacts-web/contacts";
import type { Contact } from "@merit/contacts-web/contracts";

import { AppPage } from "../../app/app-shell";

/** A contact's page in the workspace, returning to the directory as the person left it. */
export const ContactScreen = ({
  contact,
  contactsLocation,
}: {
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
      <ContactPage contact={contact} />
    </AppPage>
  );
};
