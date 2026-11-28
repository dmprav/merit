import { useLayoutEffect, useRef, useState } from "react";

import { sameDraftValue } from "./same-draft-value";

type Unavailable = { status: "unavailable" };

/**
 * Opens, closes, and saves a draft-backed editor. Opening seeds the draft with `initialDraft`
 * once the store is ready; closing an untouched draft, or discarding one, removes it so no
 * recovery indicator remains. A save that throws reports `unavailable` and keeps the draft.
 */
export const useDraftEditor = <Draft, Input, Failure>({
  initialDraft,
  ready = true,
  draft,
  onDraftChange,
  onSave,
  onClose,
}: {
  initialDraft: Draft;
  ready?: boolean;
  draft?: Draft;
  onDraftChange: (draft: Draft | undefined, cleanClose?: boolean) => void;
  onSave: (value: Input) => Failure | null | Promise<Failure | null>;
  onClose: () => void | Promise<void>;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  // The latest draft, so cleanup after an awaited close sees writing entered since.
  const latestDraft = useRef(draft);

  useLayoutEffect(() => {
    const previous = latestDraft.current;
    latestDraft.current = draft;
    if (isOpen && ready && !draft) {
      if (previous) {
        // Discard or save in another tab closed the shared draft.
        setIsOpen(false);
        void onClose();
      } else {
        onDraftChange(initialDraft);
      }
    }
  }, [isOpen, ready, draft, onClose, onDraftChange, initialDraft]);

  const close = async (discard = false) => {
    const closing = draft;
    setIsOpen(false);
    await onClose();
    // A draft written after the editor reopened while onClose was pending is not this close's to clear.
    const current = latestDraft.current;
    const unchanged = sameDraftValue(current, closing);
    if (ready && unchanged) {
      if (discard) {
        onDraftChange(undefined);
      } else if (sameDraftValue(current, initialDraft)) {
        onDraftChange(undefined, true);
      }
    }
  };

  const save = async (value: Input) => {
    setIsSaving(true);
    let failure: Failure | Unavailable | null;
    try {
      failure = await onSave(value);
    } catch {
      failure = { status: "unavailable" };
    }
    setIsSaving(false);
    return failure;
  };

  return {
    initialDraft,
    isOpen,
    isSaving,
    canResume: Boolean(draft) && !isOpen && !sameDraftValue(draft, initialDraft),
    close,
    save,
    open: () => setIsOpen(true),
  };
};
