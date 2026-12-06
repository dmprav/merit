import { useId } from "react";
import { useTranslation } from "react-i18next";

import { FormDialog } from "@merit/forms";
import { ActionMenu } from "@merit/ui/action-menu";
import { Button } from "@merit/ui/button";
import { Icon } from "@merit/ui/icon";
import { Stack } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { useEventToast, useToastWhile } from "@merit/ui/toast";

import type { Contact, ContactsData } from "../contracts";
import { workTrigger, type useContactWork } from "../controllers/contact-work";
import { ContactEditor } from "./contact-editor";
import styles from "./contacts.module.css";
import type { RenderApplicationLink } from "./links";

type ContactWork = ReturnType<typeof useContactWork>;

/** A contact's edit and archive actions, with the saved draft marked as "Resume editing". */
export const ContactActions = ({
  contact,
  buttonId,
  saving,
  hasDraft,
  onEdit,
  onArchive,
}: {
  contact: Contact;
  /** Lets focus return to the button after the work finishes. */
  buttonId: string;
  saving: boolean;
  hasDraft: boolean;
  onEdit: (contact: Contact) => void;
  onArchive: (contact: Contact) => void;
}) => {
  const { t } = useTranslation("contacts");
  const draftDescription = useId();
  const label = t("contactActions", { person: contact.name || contact.email });

  return (
    <>
      {hasDraft && (
        <span id={draftDescription} hidden>
          {t("resumeEdit")}
        </span>
      )}
      <ActionMenu
        label={label}
        trigger={
          <Button
            id={buttonId}
            {...workTrigger}
            variant="quiet"
            iconOnly
            data-draft={hasDraft || undefined}
            aria-describedby={hasDraft ? draftDescription : undefined}
            isDisabled={saving}
            aria-label={label}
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

/** The contact editor in its dialog, for a new contact or one being edited. */
export const ContactEditDialog = ({
  work,
  data,
  workspaceSlug,
}: {
  work: ContactWork;
  data: ContactsData;
  workspaceSlug: string;
}) => {
  const { t } = useTranslation("contacts");
  const { editing } = work;

  return (
    <FormDialog
      isDismissDisabled={work.editorPending}
      title={t(editing === "new" ? "addContact" : "editContact")}
      trigger={null}
      isOpen={editing !== null}
      onOpenChange={(open) => {
        if (!open) {
          work.closeEditor();
        }
      }}
    >
      {editing && (
        <ContactEditor
          data={data}
          draftStore={work.draftStore}
          onPending={work.onEditorPending}
          key={editing === "new" ? "new" : editing.id}
          workspaceSlug={workspaceSlug}
          contact={editing === "new" ? undefined : editing}
          onClose={work.closeEditor}
          onSaved={work.saved}
        />
      )}
    </FormDialog>
  );
};

/** What saving or archiving a contact reported: the toast, the alerts and the blocking reviews. */
export const ContactWorkFeedback = ({
  outcomes,
  renderApplicationLink,
}: {
  outcomes: ContactWork["outcomes"];
  renderApplicationLink: RenderApplicationLink;
}) => {
  const { t } = useTranslation("contacts");
  const { error, refreshError, outstanding, saved, retryRefresh } = outcomes;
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
