import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { PageSource } from "@merit/query/contracts";
import { Badge } from "@merit/ui/badge";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Stack } from "@merit/ui/layout";
import { PageHeader } from "@merit/ui/page-header";
import { Section, Sections } from "@merit/ui/sections";
import { Text } from "@merit/ui/text";

import type { Contact, ContactApplication, ContactsData } from "../contracts";
import { useContactWork } from "../controllers/contact-work";
import { ContactApplications } from "./contact-applications";
import { ContactActions, ContactEditDialog, ContactWorkFeedback } from "./contact-work";
import type { RenderApplicationLink } from "./links";

const Provided = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation("contacts");
  return children || <Text variant="missing">{t("notProvided")}</Text>;
};

export type ContactPageProps = {
  workspaceSlug: string;
  contact: Contact;
  /** Where the contact's applications are read; the section is omitted when the interface offers none. */
  applicationsSource?: PageSource<ContactApplication>;
  data: ContactsData;
  renderApplicationLink: RenderApplicationLink;
};

/**
 * A contact's current details, related applications and edit and archive actions; the interface
 * supplies the page frame and its navigation.
 */
export const ContactPage = ({
  workspaceSlug,
  contact,
  applicationsSource,
  data,
  renderApplicationLink,
}: ContactPageProps) => {
  const { t } = useTranslation("contacts");
  const actionsId = useId();
  const work = useContactWork({
    workspaceSlug,
    data,
    focusTarget: () => document.getElementById(actionsId),
  });

  return (
    <>
      <PageHeader
        title={contact.name || contact.email}
        actions={
          <ContactActions
            contact={contact}
            buttonId={actionsId}
            saving={work.saving}
            hasDraft={work.hasDraft(contact)}
            onEdit={work.edit}
            onArchive={work.archive}
          />
        }
      />
      <ContactWorkFeedback outcomes={work.outcomes} renderApplicationLink={renderApplicationLink} />
      {/* The contact's facts lead the page; only its titled sections share the set's boundaries. */}
      <Stack gap={7}>
        <DescriptionList layout="rows">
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
        {applicationsSource && (
          <Sections>
            <Section title={t("applications")}>
              <ContactApplications
                source={applicationsSource}
                renderApplicationLink={renderApplicationLink}
              />
            </Section>
          </Sections>
        )}
      </Stack>
      <ContactEditDialog work={work} data={data} workspaceSlug={workspaceSlug} />
    </>
  );
};
