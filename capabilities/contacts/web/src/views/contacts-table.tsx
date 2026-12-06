import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { RemotePagedContent } from "@merit/query/pages";
import { DataTable, type TableColumn } from "@merit/tables";
import { ActionMenu } from "@merit/ui/action-menu";
import { Button } from "@merit/ui/button";
import { DialogContent, SidePanel } from "@merit/ui/dialog";
import { Icon } from "@merit/ui/icon";
import { Stack } from "@merit/ui/layout";
import { PagedContent } from "@merit/ui/paged-content";
import { PersonIdentity } from "@merit/ui/person-identity";
import { Text } from "@merit/ui/text";

import type { Contact, ContactApplication } from "../contracts";

export type RenderApplicationLink = (
  record: Pick<ContactApplication, "publicId" | "title">,
  children: ReactNode,
  /** row presents a whole list row; tab opens the application at that section. */
  link: { variant: "inline" | "row"; tab?: "reviews" },
) => ReactNode;

/** Opens the contact's own page; children name the contact. */
export type RenderContactLink = (
  contact: Pick<Contact, "publicId">,
  children: ReactNode,
) => ReactNode;

type ContactRow = {
  contact: Contact;
  directoryId: string;
  saving: boolean;
  hasDraft: boolean;
  renderApplicationLink: RenderApplicationLink;
  renderContactLink: RenderContactLink;
  onEdit: (contact: Contact) => void;
  onArchive: (contact: Contact) => void;
};

// Stable cells keep dialogs and their focus targets mounted during directory updates.
const ContactIdentityCell = ({
  contact,
  renderContactLink,
}: Pick<ContactRow, "contact" | "renderContactLink">) =>
  renderContactLink(contact, <PersonIdentity name={contact.name || contact.email} />);

const ContactApplicationsCell = ({
  contact,
  renderApplicationLink,
}: Pick<ContactRow, "contact" | "renderApplicationLink">) => {
  const { t } = useTranslation("contacts");
  const [open, setOpen] = useState(false);
  const titles = contact.applicationTitles ?? [];
  if (titles.length === 0) {
    return (
      <span role="img" aria-label={t("noApplications")}>
        <Text variant="missing">—</Text>
      </span>
    );
  }

  if (!contact.applicationsSource) {
    return <Text variant="supporting">{t("applicationCount", { count: titles.length })}</Text>;
  }

  return (
    <SidePanel
      isOpen={open}
      onOpenChange={setOpen}
      title={t("applicationsFor", { person: contact.name || contact.email })}
      trigger={<Button variant="quiet">{t("applicationCount", { count: titles.length })}</Button>}
    >
      <DialogContent>
        <RemotePagedContent source={contact.applicationsSource} entries={[]} active={open}>
          {(page) => (
            <PagedContent
              {...page}
              labels={{
                loading: t("applicationsLoading"),
                failed: t("applicationsFailed"),
                unavailable: t("applicationsUnavailable"),
                more: t("applicationsMore"),
              }}
            >
              {(entries) =>
                entries.length === 0 ? (
                  <Text as="p" variant="missing">
                    {t("noApplications")}
                  </Text>
                ) : (
                  <Stack as="ul" gap={0} divided="between">
                    {entries.map((application) => (
                      <li key={application.publicId}>
                        {renderApplicationLink(
                          application,
                          <>
                            <span>{application.title}</span>{" "}
                            <Text variant="supporting">
                              {t("applicationContext", {
                                relationships: application.relationships
                                  .map((relationship) =>
                                    t(`applicationRelationships.${relationship}`),
                                  )
                                  .join(", "),
                                round: application.roundTitle,
                              })}
                            </Text>
                          </>,
                          { variant: "row" },
                        )}
                      </li>
                    ))}
                  </Stack>
                )
              }
            </PagedContent>
          )}
        </RemotePagedContent>
      </DialogContent>
    </SidePanel>
  );
};

const ContactActionsCell = (
  props: Pick<
    ContactRow,
    "contact" | "directoryId" | "saving" | "hasDraft" | "onEdit" | "onArchive"
  >,
) => {
  const { t } = useTranslation("contacts");
  const { contact, directoryId, saving, hasDraft, onEdit, onArchive } = props;
  const draftDescription = useId();

  return (
    <>
      {hasDraft && (
        <span id={draftDescription} hidden>
          {t("resumeEdit")}
        </span>
      )}
      <ActionMenu
        label={t("contactActions", { person: contact.name || contact.email })}
        trigger={
          <Button
            id={`${directoryId}-${contact.id}`}
            variant="quiet"
            iconOnly
            data-draft={hasDraft || undefined}
            aria-describedby={hasDraft ? draftDescription : undefined}
            isDisabled={saving}
            aria-label={t("contactActions", { person: contact.name || contact.email })}
          >
            <Icon name="more" />
          </Button>
        }
        items={[
          { id: "edit", label: t(hasDraft ? "resumeEdit" : "editContact") },
          { id: "archive", label: t(contact.archived ? "restore" : "archive") },
        ]}
        onAction={(action) => {
          if (action === "edit") {
            onEdit(contact);
          } else {
            onArchive(contact);
          }
        }}
      />
    </>
  );
};

export const ContactsTable = ({
  rows,
  searching,
  archived,
  hasContacts,
}: {
  rows: ContactRow[];
  searching: boolean;
  archived: boolean;
  hasContacts: boolean;
}) => {
  const { t } = useTranslation("contacts");
  const columns: TableColumn<ContactRow>[] = [
    {
      id: "name",
      header: t("name"),
      layout: { width: "28%", primary: true },
      cell: (record) => <ContactIdentityCell {...record} />,
    },
    {
      id: "affiliation",
      header: t("affiliation"),
      layout: { width: "24%" },
      cell: ({ contact }) =>
        contact.affiliation || <Text variant="missing">{t("notProvided")}</Text>,
    },
    {
      id: "email",
      header: t("email"),
      cell: ({ contact }) => contact.email || <Text variant="missing">{t("notProvided")}</Text>,
    },
    {
      id: "applications",
      header: t("applications"),
      layout: { width: "10rem" },
      cell: (record) => <ContactApplicationsCell {...record} />,
    },
    {
      id: "actions",
      header: t("actions"),
      layout: { width: "3rem", align: "end", rowActions: true },
      cell: (record) => <ContactActionsCell {...record} />,
    },
  ];

  return (
    <DataTable
      data={rows}
      density="compact"
      columns={columns}
      getRowId={(row) => row.contact.id}
      label={t("contacts")}
      emptyMessage={t(
        searching
          ? "noMatchingContacts"
          : archived
            ? "noArchivedContacts"
            : !hasContacts
              ? "noContactsYet"
              : "noActiveContacts",
      )}
    />
  );
};
