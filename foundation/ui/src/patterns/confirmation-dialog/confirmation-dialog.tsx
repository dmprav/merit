import { useId, type ReactNode } from "react";

import { Button } from "../../components/button/button";
import { ButtonBase } from "../../components/button/button-base";
import { DialogContent } from "../../components/dialog/dialog";
import { FramedDialog } from "../../components/dialog/framed-dialog";
import { Inline } from "../../components/layout/layout";
import { Notice } from "../../components/notice/notice";
import { StatusMessage } from "../status-message/status-message";
import styles from "./confirmation-dialog.module.css";

type ConfirmationDialogProps = {
  title: string;
  description: string;
  /** Supporting consequences shown between the summary and confirmation actions. */
  children?: ReactNode;
  cancelLabel: string;
  confirmLabel: string;
  pendingLabel?: string;
  intent?: "default" | "destructive";
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  onConfirm: () => void;
  trigger?: ReactNode;
  isPending?: boolean;
  error?: string | null;
};

/**
 * A narrow centered dialog for reviewing the consequences of a consequential action, such as
 * revoking an invitation or removing access, before committing. Confirm only consequential actions;
 * routine, recoverable edits proceed without confirmation, and a form dialog suits editing several
 * values. Supply `title` as a question naming the action, `description` naming the affected person
 * or work and what changes, and `children` for further consequences as plain paragraphs. Give
 * `confirmLabel` a specific action ("Revoke invitation") and `cancelLabel` a specific keep option
 * ("Keep invitation"). Cancel receives initial focus, so opening never commits. Use
 * intent="destructive" for removal or loss. The feature owns the operation: control `isOpen` and
 * `onOpenChange`, run `onConfirm`, and close after success. Set `isPending` during the operation:
 * pendingLabel replaces confirmLabel ("Revoking invitation…") and confirmation and dismissal are
 * blocked. On failure keep the dialog open and pass `error`, shown as inline danger feedback above
 * the footer so the person can retry. Pass `trigger` for the opening control; triggerless flows
 * restore focus to a useful feature control when the dialog closes. The close control uses the
 * shared "Close dialog" label. Supply localized labels and consequence text. intent="destructive"
 * renders the confirm action in the danger style.
 */
export const ConfirmationDialog = ({
  title,
  description,
  children,
  cancelLabel,
  confirmLabel,
  pendingLabel,
  intent = "default",
  isOpen,
  onOpenChange,
  onConfirm,
  trigger = null,
  isPending = false,
  error,
}: ConfirmationDialogProps) => {
  const descriptionId = useId();

  return (
    <FramedDialog
      frame="center"
      width="narrow"
      title={title}
      trigger={trigger}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissDisabled={isPending}
      aria-describedby={descriptionId}
    >
      <DialogContent
        feedback={
          error && (
            <Notice appearance="inline" tone="danger" role="alert">
              {error}
            </Notice>
          )
        }
        footer={
          <Inline justify="end" gap={3}>
            <Button
              variant="secondary"
              autoFocus
              isDisabled={isPending}
              onPress={() => onOpenChange(false)}
            >
              {cancelLabel}
            </Button>
            <ConfirmAction
              intent={intent}
              label={confirmLabel}
              pendingLabel={pendingLabel}
              pending={isPending}
              onConfirm={onConfirm}
            />
          </Inline>
        }
      >
        <div className={styles.content}>
          <p id={descriptionId} className={styles.description}>
            {description}
          </p>
          {children}
        </div>
      </DialogContent>
    </FramedDialog>
  );
};

const ConfirmAction = ({
  intent,
  label,
  pendingLabel,
  pending,
  onConfirm,
}: {
  intent: "default" | "destructive";
  label: string;
  pendingLabel?: string;
  pending: boolean;
  onConfirm: () => void;
}) => {
  const pendingMessage = pending ? (pendingLabel ?? label) : null;
  return (
    <>
      <ButtonBase
        variant={intent === "destructive" ? "destructive" : "primary"}
        aria-busy={pending}
        aria-disabled={pending}
        onPress={pending ? undefined : onConfirm}
      >
        {pendingMessage ?? label}
      </ButtonBase>
      {/* A local text announcement closes with the dialog, even when its button disappears. */}
      <StatusMessage message={pendingMessage} eventId={label} />
    </>
  );
};
