import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@merit/ui/button";
import { CollectionFilter, CollectionToolbar } from "@merit/ui/collection-toolbar";
import { Icon } from "@merit/ui/icon";
import { PageHeader } from "@merit/ui/page-header";

import { contactSearchMaxLength, type Contact, type ContactsData } from "../contracts";
import { useContactWork, workTrigger } from "../controllers/contact-work";
import { ContactEditDialog, ContactWorkFeedback } from "./contact-work";
import { ContactsTable } from "./contacts-table";
import type { RenderApplicationLink, RenderContactLink } from "./links";

type ContactsDirectoryProps = {
  renderApplicationLink: RenderApplicationLink;
  renderContactLink: RenderContactLink;
  data: ContactsData;
  workspaceSlug: string;
  contacts: Contact[];
  /** The interface keeps the (already trimmed) search and the archived filter, so a return restores them. */
  search: string;
  archived: boolean;
  onSearchChange: (search: string) => void;
  onArchivedChange: (archived: boolean) => void;
};

export const ContactsDirectory = ({
  data,
  workspaceSlug,
  contacts,
  renderApplicationLink,
  renderContactLink,
  ...filters
}: ContactsDirectoryProps) => {
  const { search, archived } = filters;
  const { t } = useTranslation("contacts");
  const directoryId = useId();
  const addId = `${directoryId}-add`;
  const work = useContactWork({
    workspaceSlug,
    data,
    // A committed archive may remove the row from the filter, so a contact that is no longer
    // listed, and a new one, hand focus to Add contact.
    focusTarget: (contactId) => {
      const target = contactId && document.getElementById(`${directoryId}-${contactId}`);
      return target && !target.matches(":disabled") ? target : document.getElementById(addId);
    },
  });

  const query = search.toLocaleLowerCase();
  const shown = contacts.filter(
    (contact) =>
      contact.archived === archived &&
      `${contact.name} ${contact.email} ${contact.affiliation} ${contact.applicationTitles?.join(" ") ?? ""}`
        .toLocaleLowerCase()
        .includes(query),
  );

  return (
    <div>
      <PageHeader
        title={t("contacts")}
        actions={
          <Button id={addId} {...workTrigger} variant="secondary" onPress={() => work.edit("new")}>
            <Icon name="add" />
            {t(work.draftStore.has(workspaceSlug) ? "resumeNew" : "addContact")}
          </Button>
        }
      />
      <DirectoryFilters count={shown.length} {...filters} />
      <ContactWorkFeedback outcomes={work.outcomes} renderApplicationLink={renderApplicationLink} />
      <ContactsTable
        rows={shown.map((contact) => ({
          contact,
          renderContactLink,
          directoryId,
          saving: work.saving,
          hasDraft: work.hasDraft(contact),
          onEdit: work.edit,
          onArchive: work.archive,
        }))}
        searching={Boolean(query)}
        archived={archived}
        hasContacts={contacts.length > 0}
      />
      <ContactEditDialog work={work} data={data} workspaceSlug={workspaceSlug} />
    </div>
  );
};

const DirectoryFilters = ({
  count,
  search,
  onSearchChange,
  archived,
  onArchivedChange: setArchived,
}: Pick<ContactsDirectoryProps, "search" | "archived" | "onSearchChange" | "onArchivedChange"> & {
  count: number;
}) => {
  const { t } = useTranslation("contacts");
  // The box shows what was typed, spaces included. A search that arrives from elsewhere (a link,
  // chip removal, Reset, Back) replaces it; the echo of our own trimmed text does not.
  const [typed, setTyped] = useState(search);
  const [seen, setSeen] = useState(search);
  if (seen !== search) {
    setSeen(search);
    if (typed.trim() !== search) {
      setTyped(search);
    }
  }

  const changeSearch = (next: string) => {
    setTyped(next);
    onSearchChange(next.trim());
  };

  return (
    <CollectionToolbar
      filterLabel={t("filter")}
      filterTitle={t("filterContacts")}
      summary={t("contactCount", { count })}
      search={{
        label: t("search"),
        clearLabel: t("clearSearch"),
        placeholder: t("searchPlaceholder"),
        maxLength: contactSearchMaxLength,
        value: typed,
        onChange: changeSearch,
      }}
      chips={
        archived
          ? [
              {
                id: "archived",
                label: t("archived"),
                removeLabel: t("removeArchivedFilter"),
                onRemove: () => setArchived(false),
              },
            ]
          : []
      }
      reset={{
        label: t("resetFilters"),
        isDisabled: !archived && !search,
        onReset: () => {
          setArchived(false);
          changeSearch("");
        },
      }}
      filters={
        <CollectionFilter
          label={t("status")}
          selectedKey={archived ? "archived" : "active"}
          onSelectionChange={(key) => setArchived(key === "archived")}
          items={[
            { id: "active", label: t("active") },
            { id: "archived", label: t("archived") },
          ]}
        />
      }
    />
  );
};
