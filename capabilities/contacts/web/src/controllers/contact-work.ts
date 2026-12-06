import { useEffect, useEffectEvent, useState } from "react";

import { useWorkflowRefresh } from "@merit/query/refresh";

import type { Contact, ContactsData } from "../contracts";
import { useContactDrafts } from "./drafts";

/** The element focus returns to; null names no specific contact: a new contact, or one no longer listed. */
type FocusTarget = (contactId: string | null) => HTMLElement | null;

/**
 * Focus is ours to restore when it rests on the page body, on a control that was disabled while
 * saving or left the page (a browser can keep reporting those until its next frame), inside a menu
 * or dialog that is closing, or on the control the work started from, where a closing menu or
 * dialog hands it back. Anywhere else a person moved it, and it stays.
 */
const focusIsLost = (origin: HTMLElement | null) => {
  const active = document.activeElement;
  return (
    !active ||
    active === document.body ||
    !active.isConnected ||
    active.matches(":disabled") ||
    active.closest("[data-exiting]") !== null ||
    active === origin
  );
};

/** Where the work started (`from`) and where focus goes once it ends (`to`). */
type FocusRequest = { from: string | null; to: string | null };

const useFocusRestore = ({ blocked, target }: { blocked: boolean; target: FocusTarget }) => {
  const [request, setRequest] = useState<FocusRequest | null>(null);
  const resolve = useEffectEvent(target);

  useEffect(() => {
    if (blocked || request === null) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      setRequest(null);
      // Focus a person moved elsewhere while a slow save ran stays where they put it.
      if (focusIsLost(resolve(request.from))) {
        resolve(request.to)?.focus();
      }
    });

    return () => cancelAnimationFrame(frame);
  }, [blocked, request]);

  return (from: string | undefined, to: string | undefined) =>
    setRequest({ from: from ?? null, to: to ?? null });
};

/** What saving or archiving a contact reported, and the refresh that follows it. */
const useContactOutcomes = (workspaceSlug: string, data: ContactsData) => {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<
    Exclude<Awaited<ReturnType<ContactsData["save"]>>, { status: "ok" }>["status"] | null
  >(null);
  const { refresh, refreshError, refreshing } = useWorkflowRefresh(() => data.refresh());
  const [outstanding, setOutstanding] = useState<{ publicId: string; title: string }[]>([]);
  const [saved, setSaved] = useState(0);

  const committed = () => {
    setError(null);
    setOutstanding([]);
    setSaved((value) => value + 1);
  };

  const contactSaved = async () => {
    committed();
    await refresh("saved");
  };

  const changeArchived = async (contact: Contact) => {
    setError(null);
    setOutstanding([]);
    setPending(true);
    let changed = false;

    try {
      const result = await data.save({
        workspaceSlug,
        contactId: contact.id,
        expectedContactRevision: contact.revision,
        action: contact.archived ? "restore" : "archive",
      });
      if (result.status === "ok") {
        changed = true;
        await contactSaved();
      } else if (result.status === "invalid" && "outstanding" in result) {
        setOutstanding(result.outstanding);
      } else {
        setError(result.status);
        if (result.status === "conflict") {
          await refresh("read");
        }
      }
    } catch {
      setError("unavailable");
    }

    setPending(false);
    return changed;
  };

  return {
    pending: pending || refreshing,
    error,
    refreshError,
    outstanding,
    saved,
    retryRefresh: () => refresh(refreshError ?? "read"),
    changeArchived,
    contactSaved,
  };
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
  const outcomes = useContactOutcomes(workspaceSlug, data);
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
      restoreFocus(editedId, editedId);
    },
    saved: () => {
      setEditing(null);
      void contactSaved().then(() => restoreFocus(editedId, editedId));
    },
    archive: (contact: Contact) =>
      void changeArchived(contact).then((changed) =>
        restoreFocus(contact.id, changed ? undefined : contact.id),
      ),
    hasDraft: (contact: Contact) => draftStore.has(workspaceSlug, contact.id),
  };
};
