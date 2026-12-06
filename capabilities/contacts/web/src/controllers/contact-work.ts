import { useEffect, useEffectEvent, useState } from "react";

import type { Contact, ContactsData } from "../contracts";
import { useContactsDirectory } from "./directory";
import { useContactDrafts } from "./drafts";

/** The element focus returns to; null names the contact that was not specified (a new contact). */
type FocusTarget = (contactId: string | null) => HTMLElement | null;

const useFocusRestore = ({ blocked, target }: { blocked: boolean; target: FocusTarget }) => {
  const [request, setRequest] = useState<{ contactId: string | null } | null>(null);
  const resolve = useEffectEvent(target);

  useEffect(() => {
    if (blocked || request === null) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      setRequest(null);
      resolve(request.contactId)?.focus();
    });

    return () => cancelAnimationFrame(frame);
  }, [blocked, request]);

  return (contactId?: string) => setRequest({ contactId: contactId ?? null });
};

/**
 * Editing and archiving a contact from the directory or from the contact's own page: the editor's
 * dialog state, the outcomes of archiving, and the draft marker. The two places differ only in
 * where focus returns, so each supplies `focusTarget`.
 */
export const useContactWork = ({
  workspaceSlug,
  data,
  focusTarget,
}: {
  workspaceSlug: string;
  data: ContactsData;
  focusTarget: FocusTarget;
}) => {
  const draftStore = useContactDrafts();
  const outcomes = useContactsDirectory(workspaceSlug, data);
  const { pending: saving, changeArchived, contactSaved } = outcomes;
  const [editing, setEditing] = useState<Contact | "new" | null>(null);
  const [editorPending, setEditorPending] = useState(false);
  const restoreFocus = useFocusRestore({
    blocked: saving || editing !== null || editorPending,
    target: focusTarget,
  });

  const editedId = editing && editing !== "new" ? editing.id : undefined;

  return {
    outcomes,
    draftStore,
    saving,
    editing,
    editorPending,
    edit: setEditing,
    onEditorPending: setEditorPending,
    closeEditor: () => {
      setEditing(null);
      restoreFocus(editedId);
    },
    saved: () => {
      setEditing(null);
      void contactSaved().then(() => restoreFocus(editedId));
    },
    /** A committed change may remove the row from the directory's filter, so focus leaves it. */
    archive: (contact: Contact) =>
      void changeArchived(contact).then((changed) =>
        restoreFocus(changed ? undefined : contact.id),
      ),
    hasDraft: (contact: Contact) => draftStore.has(workspaceSlug, contact.id),
  };
};
