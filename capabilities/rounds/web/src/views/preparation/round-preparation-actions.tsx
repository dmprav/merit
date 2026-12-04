import { useTranslation } from "react-i18next";

import { useFormat } from "@merit/i18n/format";
import { ActionMenu } from "@merit/ui/action-menu";
import { Button } from "@merit/ui/button";
import { ConfirmationDialog } from "@merit/ui/confirmation-dialog";
import { Icon } from "@merit/ui/icon";
import { showToast, useEventToast, useToastWhile } from "@merit/ui/toast";

import { preparationError } from "./messages";
import styles from "./preparation.module.css";
import type { PreparationEditing } from "./use-preparation-editing";

export type RoundPreparationProps = { preparation: PreparationEditing };

export const RoundActions = ({
  hasApplications,
  pending,
  onDelete,
  triggerRef,
}: {
  hasApplications: boolean;
  pending: boolean;
  onDelete: () => void;
  triggerRef: (element: HTMLButtonElement | null) => void;
}) => {
  const { t } = useTranslation("roundPreparation");
  if (hasApplications) {
    return null;
  }

  return (
    <div className={styles.actions}>
      <ActionMenu
        label={t("preparation.moreActions")}
        trigger={
          <Button
            ref={triggerRef}
            variant="quiet"
            isDisabled={pending}
            iconOnly
            aria-label={t("preparation.moreActions")}
          >
            <Icon name="more" />
          </Button>
        }
        items={[{ id: "delete", label: t("preparation.delete") }]}
        onAction={onDelete}
      />
    </div>
  );
};

export const RoundDeleteConfirmation = ({ preparation }: RoundPreparationProps) => {
  const { t } = useTranslation(["roundPreparation", "common"]);
  const { money } = useFormat();
  if (preparation.round.applicationCount) {
    return null;
  }

  return (
    <ConfirmationDialog
      title={t("preparation.deleteTitle")}
      description={t("preparation.deleteDescription", { title: preparation.round.title })}
      cancelLabel={t("common:cancel")}
      confirmLabel={t(
        preparation.needsDeleteRefresh ? "preparation.refresh" : "preparation.delete",
      )}
      pendingLabel={t("preparation.deleting")}
      intent="destructive"
      isOpen={preparation.deleting}
      onOpenChange={preparation.setDeleting}
      isPending={preparation.pending}
      error={preparationError(t, preparation.deleteError, money, "delete")}
      onConfirm={preparation.confirmDelete}
    />
  );
};

export const RoundFeedback = ({ preparation }: RoundPreparationProps) => {
  const { t } = useTranslation("roundPreparation");
  const { money } = useFormat();
  const { undo, feedback, refreshError } = preparation;
  const canUndo = undo !== null && preparation.revision <= undo.revision;

  const undoSave = async () => {
    const failure = preparationError(t, await preparation.undoSave(), money);
    if (failure) {
      showToast({ tone: "danger", message: failure });
    }
  };

  useEventToast(
    `${feedback.event}/${canUndo}`,
    feedback.outcome && (feedback.outcome !== "undoable" || canUndo)
      ? {
          tone: "success",
          message: t(feedback.outcome === "undone" ? "preparation.undone" : "preparation.saved"),
          action: canUndo
            ? { label: t("preparation.undo"), onPress: () => void undoSave() }
            : undefined,
        }
      : null,
  );

  useToastWhile(
    refreshError && {
      tone: "warning",
      message: t(
        refreshError === "saved" ? "preparation.refreshError" : "preparation.refreshReadError",
      ),
      action: {
        label: t("preparation.refresh"),
        onPress: () => void preparation.refresh(refreshError),
      },
    },
  );

  return null;
};
