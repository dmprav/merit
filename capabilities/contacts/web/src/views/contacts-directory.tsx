import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { FormDialog } from "@merit/forms";
import { Button } from "@merit/ui/button";
import { CollectionFilter, CollectionToolbar } from "@merit/ui/collection-toolbar";
import { Icon } from "@merit/ui/icon";
import { Stack } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { PageHeader } from "@merit/ui/page-header";
import { useEventToast, useToastWhile } from "@merit/ui/toast";

import { contactSearchMaxLength, type Contact, type ContactsData } from "../contracts";
import { useContactsDirectory } from "../controllers/directory";
import { useContactDrafts } from "../controllers/drafts";
import { ContactEditor } from "./contact-editor";
import {
  type RenderApplicationLink,
  type RenderContactLink,
  ContactsTable,
} from "./contacts-table";
import styles from "./contacts.module.css";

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

const useContactsFocusRestore = ({
  directoryId,
  blocked,
}: {
  directoryId: string;
  blocked: boolean;
}) => {
  const restoreTargetRef = useRef<string | null | undefined>(undefined);
  const [focusRequest, setFocusRequest] = useState(0);

  useEffect(() => {
    if (blocked || restoreTargetRef.current === undefined) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      const contactId = restoreTargetRef.current;
      restoreTargetRef.current = undefined;

      if (contactId === undefined) {
        return;
      }

      const target = document.getElementById(`${directoryId}-${contactId ?? "add"}`);
      (target && !target.matches(":disabled")
        ? target
        : document.getElementById(`${directoryId}-add`)
      )?.focus();
    });

    return () => cancelAnimationFrame(frame);
  }, [blocked, directoryId, focusRequest]);

  return (contactId?: string) => {
    restoreTargetRef.current = contactId ?? null;
    setFocusRequest((count) => count + 1);
  };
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
  const draftStore = useContactDrafts();
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState<Contact | "new" | null>(null);
  const work = useContactsDirectory(workspaceSlug, data);
  const { pending: saving, changeArchived, contactSaved } = work;
  const restoreFocus = useContactsFocusRestore({
    directoryId,
    blocked: saving || editing !== null || pending,
  });

  const closeEditor = () => {
    const contactId = editing && editing !== "new" ? editing.id : undefined;
    setEditing(null);
    restoreFocus(contactId);
  };

  const query = search.trim().toLocaleLowerCase();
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
          <Button id={`${directoryId}-add`} variant="secondary" onPress={() => setEditing("new")}>
            <Icon name="add" />
            {t(draftStore.has(workspaceSlug) ? "resumeNew" : "addContact")}
          </Button>
        }
      />
      <DirectoryFilters count={shown.length} {...filters} />
      <DirectoryFeedback work={work} renderApplicationLink={renderApplicationLink} />
      <ContactsTable
        rows={shown.map((contact) => ({
          contact,
          renderApplicationLink,
          renderContactLink,
          directoryId,
          saving,
          hasDraft: draftStore.has(workspaceSlug, contact.id),
          onEdit: setEditing,
          // The query can still render the old row after a committed archive-state change.
          onArchive: (item: Contact) =>
            void changeArchived(item).then((changed) =>
              restoreFocus(changed ? undefined : item.id),
            ),
        }))}
        searching={Boolean(query)}
        archived={archived}
        hasContacts={contacts.length > 0}
      />
      <FormDialog
        isDismissDisabled={pending}
        title={t(editing === "new" ? "addContact" : "editContact")}
        trigger={null}
        isOpen={editing !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeEditor();
          }
        }}
      >
        {editing && (
          <ContactEditor
            data={data}
            draftStore={draftStore}
            onPending={setPending}
            key={editing === "new" ? "new" : editing.id}
            workspaceSlug={workspaceSlug}
            contact={editing === "new" ? undefined : editing}
            onClose={closeEditor}
            onSaved={() => {
              const contactId = editing === "new" ? undefined : editing.id;
              setEditing(null);
              void contactSaved().then(() => restoreFocus(contactId));
            }}
          />
        )}
      </FormDialog>
    </div>
  );
};

const DirectoryFeedback = ({
  work,
  renderApplicationLink,
}: {
  work: ReturnType<typeof useContactsDirectory>;
  renderApplicationLink: RenderApplicationLink;
}) => {
  const { t } = useTranslation("contacts");
  const { error, refreshError, outstanding, saved, retryRefresh } = work;
  useEventToast(saved, { tone: "success", message: t("saved") });
  useToastWhile(
    refreshError && {
      tone: "warning",
      message: t(refreshError === "saved" ? "refreshError" : "refreshReadError"),
      action: { label: t("refresh"), onPress: () => void retryRefresh() },
    },
  );

  return (
    <>
      {(error || refreshError || outstanding.length > 0) && (
        <div className={styles.feedback}>
          <Stack gap={3}>
            {error && (
              <Notice tone="danger" role="alert">
                {t(error === "conflict" ? "conflict" : "error")}
              </Notice>
            )}
            {outstanding.length > 0 && (
              <Notice as="div" tone="warning">
                <p>{t("outstandingContacts")}</p>
                <ul>
                  {outstanding.map((item) => (
                    <li key={item.publicId}>
                      {renderApplicationLink(item, item.title, {
                        variant: "inline",
                        tab: "reviews",
                      })}
                    </li>
                  ))}
                </ul>
              </Notice>
            )}
          </Stack>
        </div>
      )}
    </>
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
