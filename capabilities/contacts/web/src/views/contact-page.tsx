import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Badge } from "@merit/ui/badge";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { PageHeader } from "@merit/ui/page-header";
import { Text } from "@merit/ui/text";

import type { Contact } from "../contracts";

const Provided = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation("contacts");
  return children || <Text variant="missing">{t("notProvided")}</Text>;
};

/** A contact's current details; the interface supplies the page frame and its navigation. */
export const ContactPage = ({ contact }: { contact: Contact }) => {
  const { t } = useTranslation("contacts");

  return (
    <>
      <PageHeader title={contact.name || contact.email} />
      <DescriptionList layout="rows">
        <DescriptionListItem label={t("name")}>
          <Provided>{contact.name}</Provided>
        </DescriptionListItem>
        <DescriptionListItem label={t("email")}>
          <Provided>{contact.email}</Provided>
        </DescriptionListItem>
        <DescriptionListItem label={t("affiliation")}>
          <Provided>{contact.affiliation}</Provided>
        </DescriptionListItem>
        {contact.archived && (
          <DescriptionListItem label={t("status")}>
            <Badge>{t("archived")}</Badge>
          </DescriptionListItem>
        )}
      </DescriptionList>
    </>
  );
};
