import type { ReactNode } from "react";

import { DialogContent } from "@merit/ui/dialog";
import { EditorLoading } from "@merit/ui/editor-loading";

import { RetainedDraftNotice } from "./retained-draft";

/**
 * The frame around a draft-backed editor's form: nothing while closed, a loading frame while the
 * draft is not ready, the retained draft with copy and discard once saving is denied for good, and
 * `children` (the form) otherwise. `fields` are the draft's labelled values, copied as plain text.
 */
export const DraftWriting = ({
  state,
  loadingLabel,
  retained,
  closeAction,
  children,
}: {
  state: "closed" | "loading" | "retained" | "form";
  loadingLabel: string;
  retained: {
    title: string;
    message: string;
    fields: readonly (readonly [label: string, value: string])[];
    onDiscard: () => void;
  };
  closeAction: ReactNode;
  children: ReactNode;
}) => {
  if (state === "closed") {
    return null;
  }
  if (state === "loading") {
    return (
      <DialogContent label={loadingLabel}>
        <EditorLoading />
        {closeAction}
      </DialogContent>
    );
  }
  if (state === "retained") {
    return (
      <DialogContent role="group" label={retained.title}>
        <RetainedDraftNotice
          autoFocus
          title={retained.title}
          message={retained.message}
          textToCopy={retained.fields.map(([label, value]) => `${label}\n${value}`).join("\n\n")}
          onDiscard={retained.onDiscard}
        />
        {closeAction}
      </DialogContent>
    );
  }
  return children;
};
