import { useState, type ReactNode } from "react";

/** Why a person can no longer save what they are writing; each is a message key in the editor's namespace. */
export type EditorDenial =
  | "validation.roundEnded"
  | "editor.withdrawn"
  | "editor.accessLost"
  | "editor.signedOut";

/** What an editor shows: nothing, a loading frame, the retained draft after a denial, or the form. */
export type EditorWritingState = "closed" | "loading" | "retained" | "form";

type SaveFailure = { status: string; error?: string } | null;

const denialFor = (failure: SaveFailure): EditorDenial | null => {
  if (failure?.status === "invalid" && failure.error === "round_ended") {
    return "validation.roundEnded";
  }
  if (failure?.status === "invalid" && failure.error === "application_withdrawn") {
    return "editor.withdrawn";
  }
  if (
    failure?.status === "not_found" ||
    (failure?.status === "invalid" && failure.error === "application_not_found")
  ) {
    return "editor.accessLost";
  }
  return failure?.status === "signed_out" ? "editor.signedOut" : null;
};

/**
 * Derives what a draft editor shows once, so the form, the retained-draft notice and the saved
 * record around them agree: a save the server refuses for good (round ended, application withdrawn
 * or gone, signed out) swaps the form for the retained draft until the editor closes or reopens.
 * `unavailable` is a reason known before saving.
 */
export const useEditorWriting = <Input, Failure extends SaveFailure>(
  editor: {
    isOpen: boolean;
    draft: unknown;
    isSaving: boolean;
    canResume: boolean;
    open: () => void;
    close: (discard?: boolean) => Promise<void>;
    save: (value: Input) => Promise<Failure>;
  },
  { ready, unavailable }: { ready: boolean; unavailable: EditorDenial | null },
) => {
  const [denied, setDenied] = useState<EditorDenial | null>(null);
  const reason = unavailable ?? denied;
  let state: EditorWritingState = "form";
  if (!editor.isOpen) {
    state = "closed";
  } else if (!ready || !editor.draft) {
    state = "loading";
  } else if (reason) {
    state = "retained";
  }

  return {
    state,
    reason,
    /** For the close control: it takes focus while there is no form to focus, and waits out a save. */
    closeState: { autoFocus: state === "loading", isDisabled: editor.isSaving },
    /**
     * What a composer places around the editor: the saved record unless the form shows it, the
     * action, the close control, the action again to recover a draft nobody can save, and the
     * writing frame unless closed.
     */
    slots: ({
      summary,
      action,
      closeAction,
      renderWriting,
    }: {
      summary: ReactNode;
      action: ReactNode;
      closeAction: ReactNode;
      renderWriting: (closeAction: ReactNode) => ReactNode;
    }) => ({
      summary: state === "form" ? null : summary,
      action,
      closeAction,
      recoveryAction: unavailable && editor.canResume ? action : null,
      editor: state === "closed" ? null : renderWriting(null),
    }),
    open: () => {
      setDenied(null);
      editor.open();
    },
    close: async (discard?: boolean) => {
      setDenied(null);
      await editor.close(discard);
    },
    save: async (value: Input) => {
      const failure = await editor.save(value);
      setDenied(denialFor(failure));
      return failure;
    },
  };
};
