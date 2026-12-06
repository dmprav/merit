import { useTranslation } from "react-i18next";

import { DataTable, type TableColumn } from "@merit/tables";
import { PersonIdentity } from "@merit/ui/person-identity";
import { Text } from "@merit/ui/text";

import type { Contact } from "../contracts";
import { ContactActions } from "./contact-work";
import type { RenderContactLink } from "./links";

type ContactRow = {
  contact: Contact;
  directoryId: string;
  saving: boolean;
  hasDraft: boolean;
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

const ContactApplicationsCell = ({ contact }: Pick<ContactRow, "contact">) => {
  const { t } = useTranslation("contacts");
  const count = contact.applicationTitles?.length ?? 0;

  return count === 0 ? (
    <span role="img" aria-label={t("noApplications")}>
      <Text variant="missing">—</Text>
    </span>
  ) : (
    <Text variant="supporting">{t("applicationCount", { count })}</Text>
  );
};

const ContactActionsCell = ({
  contact,
  directoryId,
  saving,
  hasDraft,
  onEdit,
  onArchive,
}: Pick<
  ContactRow,
  "contact" | "directoryId" | "saving" | "hasDraft" | "onEdit" | "onArchive"
>) => (
  <ContactActions
    contact={contact}
    buttonId={`${directoryId}-${contact.id}`}
    saving={saving}
    hasDraft={hasDraft}
    onEdit={onEdit}
    onArchive={onArchive}
  />
);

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
