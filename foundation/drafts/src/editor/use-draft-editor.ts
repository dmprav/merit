import { useLayoutEffect, useRef, useState } from "react";

import { sameDraftValue } from "../same-draft-value";

type Unavailable = { status: "unavailable" };

/**
 * Opens, closes, and saves a draft-backed editor. Opening seeds the draft with `initialDraft`
 * once the store is ready; closing an untouched draft, or discarding one, removes it so no
 * recovery indicator remains. "Untouched" means equal to the draft seeded on open, not to the
 * live `initialDraft`, which can change when the saved record does. A save that throws reports
 * `unavailable` and keeps the draft.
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
  onDraftChange: (draft: Draft | undefined, pristine?: boolean) => void;
  onSave: (value: Input) => Failure | null | Promise<Failure | null>;
  onClose: () => void | Promise<void>;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [saving, setSaving] = useState<{ draft: Draft | undefined } | null>(null);
  // The latest draft, so cleanup after an awaited close sees writing entered since.
  const latestDraft = useRef(draft);
  // The draft seeded on open; undefined when none was seeded this session (e.g. recovered from storage).
  const [seeded, setSeeded] = useState<{ draft: Draft } | undefined>(undefined);
  // The seed as of the last commit, so a close resuming after onClose sees a seed ended since.
  const latestSeed = useRef(seeded);
  const untouchedDraft = seeded ? seeded.draft : initialDraft;

  useLayoutEffect(() => {
    const previous = latestDraft.current;
    latestDraft.current = draft;
    // The seed ends its session when the draft goes away or diverges from it (a missing draft never equals the seed); returning to it later is a write of its own.
    let seed = seeded && sameDraftValue(draft, seeded.draft) ? seeded : undefined;
    if (isOpen && ready && !draft && !saving) {
      if (previous) {
        // Discard or save in another tab closed the shared draft.
        setIsOpen(false);
        void onClose();
      } else {
        // initialDraft is rebuilt every render, so keep an equal seed to avoid re-rendering.
        seed =
          seeded && sameDraftValue(seeded.draft, initialDraft) ? seeded : { draft: initialDraft };
        onDraftChange(initialDraft, true);
      }
    }
    latestSeed.current = seed;
    if (seed !== seeded) {
      setSeeded(seed);
    }
  }, [isOpen, ready, draft, saving, seeded, onClose, onDraftChange, initialDraft]);

  const close = async (discard = false) => {
    const closing = draft;
    setIsOpen(false);
    await onClose();
    // A draft written after the editor reopened while onClose was pending is not this close's to clear.
    const current = latestDraft.current;
    const unchanged = sameDraftValue(current, closing);
    const seed = latestSeed.current;
    if (ready && unchanged) {
      if (discard) {
        onDraftChange(undefined);
      } else if (sameDraftValue(current, seed ? seed.draft : initialDraft)) {
        onDraftChange(undefined, true);
      }
    }
  };

  const save = async (value: Input) => {
    setSaving({ draft });
    let failure: Failure | Unavailable | null;
    try {
      failure = await onSave(value);
    } catch {
      failure = { status: "unavailable" };
    }
    if (failure && draft && !latestDraft.current) {
      onDraftChange(draft);
    }
    setSaving(null);
    return failure;
  };

  return {
    initialDraft,
    isOpen,
    isSaving: Boolean(saving),
    draft: draft ?? saving?.draft,
    canResume: Boolean(draft) && !isOpen && !sameDraftValue(draft, untouchedDraft),
    close,
    save,
    open: () => setIsOpen(true),
  };
};
