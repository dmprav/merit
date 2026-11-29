import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { contactDetailsSchema, type ContactDetails } from "@merit/contacts/domain";

import type { Contact, ContactsData } from "../contracts";
import type { useContactDrafts } from "./drafts";

type UseContactEditorOptions = {
  workspaceSlug: string;
  contact?: Contact;
  data: ContactsData;
  onSaved: (contact: Contact) => void;
  onClose: () => void;
  onPending: (pending: boolean) => void;
  draftStore: ReturnType<typeof useContactDrafts>;
};

export const useContactEditor = ({
  workspaceSlug,
  contact,
  data,
  onSaved,
  onClose,
  onPending,
  draftStore,
}: UseContactEditorOptions) => {
  const { t } = useTranslation("contacts");
  const [pending, setPending] = useState(false);
  const { id, baseline, clear, ...editing } = useContactDraft({
    workspaceSlug,
    contact,
    data,
    draftStore,
  });

  useEffect(() => {
    onPending(pending);
    return () => onPending(false);
  }, [pending, onPending]);

  return {
    ...editing,
    discard: () => {
      clear();
      onClose();
    },
    save: async (details: ContactDetails) => {
      setPending(true);

      let failure: string | null = null;
      try {
        const values = contactDetailsSchema.parse(details);
        const result = await data.save({
          workspaceSlug,
          contactId: id,
          ...(contact
            ? { action: "update", details: changedFields(baseline, values) }
            : { action: "create", details: values }),
        });
        if (result.status !== "ok") {
          failure = t(
            result.status === "not_found"
              ? "missingContact"
              : result.status === "signed_out"
                ? "accessLost"
                : "error",
          );
        } else {
          clear();
          onSaved(result.contact);
        }
      } catch {
        failure = t("error");
      }

      setPending(false);
      return failure;
    },
  };
};

const useContactDraft = ({
  workspaceSlug,
  contact,
  data,
  draftStore,
}: Pick<UseContactEditorOptions, "workspaceSlug" | "contact" | "data" | "draftStore">) => {
  const savedDraft = draftStore.get(workspaceSlug, contact?.id);
  const [id] = useState(() => savedDraft?.id ?? contact?.id ?? crypto.randomUUID());
  const current = data.contacts.find((item) => item.id === id);
  const missing = Boolean(contact && !current);

  const [baseline] = useState<ContactDetails>(() => ({
    name: current?.name ?? contact?.name ?? "",
    email: current?.email ?? contact?.email ?? "",
    affiliation: current?.affiliation ?? contact?.affiliation ?? "",
  }));
  // Older recovered snapshots did not record which fields the person edited.
  const [reviewSaved] = useState(() => Boolean(contact && savedDraft && !savedDraft.baseline));
  const [value, setValue] = useState<ContactDetails>(() => {
    if (!savedDraft) {
      return baseline;
    }
    return savedDraft.baseline
      ? { ...baseline, ...changedFields(savedDraft.baseline, savedDraft.value) }
      : savedDraft.value;
  });

  const clear = () => draftStore.set(workspaceSlug, contact?.id, undefined);

  return {
    missing,
    savedForComparison: reviewSaved ? current : undefined,
    value,
    change: (next: ContactDetails) => {
      setValue(next);
      const changed = Object.keys(changedFields(baseline, next)).length > 0;
      draftStore.set(
        workspaceSlug,
        contact?.id,
        changed ? { id, value: next, baseline: reviewSaved ? undefined : baseline } : undefined,
      );
    },
    id,
    baseline,
    clear,
  };
};

const changedFields = (baseline: ContactDetails, edited: ContactDetails) => {
  const changes: Partial<ContactDetails> = {};
  for (const field of ["name", "email", "affiliation"] as const) {
    if (baseline[field] !== edited[field]) {
      changes[field] = edited[field];
    }
  }
  return changes;
};
