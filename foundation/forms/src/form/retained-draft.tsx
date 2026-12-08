import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@merit/ui/button";
import { Inline } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { showToast } from "@merit/ui/toast";

import styles from "./retained-draft.module.css";

/**
 * Under a field whose draft differs from the latest saved version: the saved value, so the person
 * compares it where they edit instead of in a separate panel. Place it after the field's control.
 * Supply `label` (for example "Now saved as") and the saved value as `children`.
 */
export const SavedValue = ({ label, children }: { label: string; children: ReactNode }) => (
  <p className={styles.savedValue}>
    <span className={styles.savedLabel}>{label}</span> {children}
  </p>
);

const RetainedDraftActions = ({
  copyLabel,
  copyingLabel,
  discardLabel,
  copying,
  isDisabled,
  onCopy,
  onDiscard,
}: {
  copyLabel: string;
  copyingLabel: string;
  discardLabel: string;
  copying: boolean;
  isDisabled: boolean;
  onCopy: () => void;
  onDiscard?: () => void;
}) => (
  <Inline>
    <Button variant="quiet" isDisabled={isDisabled || copying} onPress={onCopy}>
      {copying ? copyingLabel : copyLabel}
    </Button>
    {onDiscard && (
      <Button variant="quiet" isDisabled={isDisabled} onPress={onDiscard}>
        {discardLabel}
      </Button>
    )}
  </Inline>
);

const useRetainedDraftLabels = (labels: {
  copyLabel?: string;
  copyingLabel?: string;
  copiedLabel?: string;
  copyFailedLabel?: string;
  discardLabel?: string;
}) => {
  const { t } = useTranslation("common");
  return {
    copyLabel: labels.copyLabel ?? t("retainedDraft.copy", { defaultValue: "Copy draft" }),
    copyingLabel: labels.copyingLabel ?? t("retainedDraft.copying", { defaultValue: "Copying…" }),
    copiedLabel: labels.copiedLabel ?? t("retainedDraft.copied", { defaultValue: "Draft copied" }),
    copyFailedLabel:
      labels.copyFailedLabel ??
      t("retainedDraft.copyFailed", { defaultValue: "Could not copy draft." }),
    discardLabel:
      labels.discardLabel ?? t("retainedDraft.discard", { defaultValue: "Discard draft" }),
  };
};

const useNoticeFocus = (autoFocus: boolean, ref?: RefObject<HTMLElement | null>) => {
  const internalRef = useRef<HTMLElement>(null);
  const notice = ref ?? internalRef;
  useLayoutEffect(() => {
    if (autoFocus && document.activeElement === document.body) {
      notice.current?.focus();
    }
  }, [autoFocus, notice]);

  return { ref: notice, tabIndex: autoFocus || ref ? -1 : undefined };
};

/**
 * Preserves unsaved writing when an editor can no longer save (access lost, record deleted, or
 * withdrawn) so the author can copy it out or discard it. Supply `title`, `message` and
 * `textToCopy`, and render the retained writing as `children` below the notice. Copy uses the
 * clipboard and confirms with a success or danger toast. The copy, copying, copied, copy-failed and
 * discard labels default to shared messages; override them with copyLabel, copyingLabel,
 * copiedLabel, copyFailedLabel and discardLabel. Pass `onDiscard` to offer discarding the draft;
 * omit it to offer only Copy. isDisabled blocks both actions. Set autoFocus when a focused editor
 * can be replaced by this notice. Focus moves to the notice if its previous target was removed.
 * Supply a ref to focus the notice when it stays mounted but another control disappears.
 */
export const RetainedDraftNotice = ({
  title,
  message,
  copyLabel,
  copyingLabel,
  copiedLabel,
  copyFailedLabel,
  discardLabel,
  textToCopy,
  autoFocus = false,
  ref,
  onDiscard,
  isDisabled = false,
  children,
}: {
  title: string;
  message: ReactNode;
  copyLabel?: string;
  copyingLabel?: string;
  copiedLabel?: string;
  copyFailedLabel?: string;
  discardLabel?: string;
  textToCopy: string;
  autoFocus?: boolean;
  ref?: RefObject<HTMLElement | null>;
  onDiscard?: () => void;
  isDisabled?: boolean;
  children?: ReactNode;
}) => {
  const labels = useRetainedDraftLabels({
    copyLabel,
    copyingLabel,
    copiedLabel,
    copyFailedLabel,
    discardLabel,
  });
  const [copying, setCopying] = useState(false);
  const focus = useNoticeFocus(autoFocus, ref);

  const copy = async () => {
    setCopying(true);
    try {
      await navigator.clipboard.writeText(textToCopy);
      showToast({ tone: "success", message: labels.copiedLabel });
    } catch {
      showToast({ tone: "danger", message: labels.copyFailedLabel });
    }
    setCopying(false);
  };

  return (
    <section {...focus} className={styles.banner} aria-label={title}>
      <Notice
        as="div"
        appearance="inline"
        tone="warning"
        title={title}
        actions={
          <RetainedDraftActions
            copyLabel={labels.copyLabel}
            copyingLabel={labels.copyingLabel}
            discardLabel={labels.discardLabel}
            copying={copying}
            isDisabled={isDisabled}
            onCopy={() => void copy()}
            onDiscard={onDiscard}
          />
        }
      >
        <p>{message}</p>
      </Notice>
      {children && <div className={styles.retainedContent}>{children}</div>}
    </section>
  );
};
