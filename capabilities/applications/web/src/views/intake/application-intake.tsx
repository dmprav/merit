import type { TFunction } from "i18next";
import { type Ref } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@merit/ui/button";
import { Icon } from "@merit/ui/icon";
import { InlineName } from "@merit/ui/inline-name";
import { useEventToast, useToastWhile } from "@merit/ui/toast";
import { Tooltip } from "@merit/ui/tooltip";

import type { IntakeSection } from "../../controllers/intake/intake-state";
import type { ApplicationIntakeController } from "../../controllers/intake/use-application-intake";
import { IntakeConfirmations } from "./intake-confirmations";
import { intakeError } from "./messages";

export { IntakeControls, WithdrawalStatus } from "./intake-controls";

export const IntakeSectionEditButton = ({
  intake,
  hasSummary,
  section,
  triggerRef,
  onReveal,
}: {
  intake: Pick<ApplicationIntakeController, "canOpen" | "changed" | "pending" | "open">;
  hasSummary: boolean;
  section: Exclude<IntakeSection, "title">;
  triggerRef?: Ref<HTMLButtonElement>;
  onReveal?: () => void;
}) => {
  const { t } = useTranslation("applicationIntake");
  if (!intake.canOpen(section)) {
    return null;
  }

  const changed = intake.changed(section);
  const labels = {
    details: changed
      ? "intake.resumeSummary"
      : hasSummary
        ? "intake.editSummary"
        : "intake.addSummary",
    content: changed ? "intake.resumeContent" : "intake.editContent",
    metadata: changed ? "intake.resumeMetadata" : "intake.editMetadata",
    reason: changed ? "intake.resumeMetadata" : "intake.editMetadata",
  } as const;
  const label = t(labels[section]);
  const addSummary = section === "details" && !hasSummary;

  return (
    <IntakeEditButton
      label={label}
      changed={changed}
      add={addSummary}
      isDisabled={intake.pending}
      triggerRef={triggerRef}
      onPress={() => {
        intake.open(section);
        onReveal?.();
      }}
    />
  );
};

export const IntakeEditButton = ({
  label,
  changed = false,
  add = false,
  isDisabled,
  triggerRef,
  onPress,
}: {
  label: string;
  changed?: boolean;
  add?: boolean;
  isDisabled: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
  onPress: () => void;
}) => {
  return (
    <Tooltip content={label}>
      <Button
        ref={triggerRef}
        variant="quiet"
        isDisabled={isDisabled}
        iconOnly={!add}
        data-draft={changed || undefined}
        aria-label={label}
        onPress={onPress}
      >
        {add ? (
          <>
            <Icon name="add" />
            {label}
          </>
        ) : (
          <Icon name="edit" />
        )}
      </Button>
    </Tooltip>
  );
};

export const IntakeTitle = ({
  intake,
  titleRef,
  onReveal,
}: {
  intake: Pick<
    ApplicationIntakeController,
    | "application"
    | "withdrawn"
    | "preparing"
    | "pending"
    | "unsavedContent"
    | "rename"
    | "ready"
    | "revision"
    | "needsRefresh"
    | "refresh"
  >;
  titleRef?: Ref<HTMLSpanElement>;
  onReveal: () => void;
}) => {
  const { t } = useTranslation(["applicationIntake", "common"]);
  // A withdrawn application is read-only, so its title cannot be renamed or corrected.
  if (intake.withdrawn) {
    return (
      <span ref={titleRef} tabIndex={-1}>
        {intake.application.title}
      </span>
    );
  }

  return (
    <span ref={titleRef} tabIndex={-1}>
      <InlineName
        value={intake.application.title}
        label={t(intake.preparing ? "intake.rename" : "intake.renameRecorded")}
        errorMessage={t("intake.saveError")}
        conflictRecovery={{
          revision: intake.revision,
          label: t(intake.needsRefresh ? "intake.refresh" : "intake.replace"),
          message: t(intake.needsRefresh ? "intake.refreshReadError" : "intake.conflict"),
        }}
        isPreparing={!intake.ready}
        isDisabled={intake.pending || intake.unsavedContent}
        onSave={async (title) => {
          if (intake.needsRefresh) {
            await intake.refresh();
            return { status: "conflict" };
          }
          const error = await intake.rename(title);
          if (error?.status === "conflict") {
            return { status: "conflict" };
          }
          if (!error && !intake.preparing) {
            onReveal();
          }
          return intakeError(t, error);
        }}
      />
    </span>
  );
};

export const intakeMenuItems = (
  actions: ApplicationIntakeController["menuActions"],
  t: TFunction<"applicationIntake">,
) => {
  const labels = {
    title: "intake.resumeTitle",
    start_revision: "intake.startRevision",
    discard_revision: "intake.discardRevision",
    correct: "intake.correct",
    withdraw: "intake.withdraw",
    delete: "intake.delete",
  } as const;
  return actions.map((id) => ({ id, label: t(labels[id]) }));
};

export const IntakeFeedback = ({
  intake,
}: {
  intake: Pick<
    ApplicationIntakeController,
    | "application"
    | "confirmation"
    | "setConfirmation"
    | "refreshError"
    | "refreshing"
    | "refresh"
    | "error"
    | "saved"
    | "pending"
    | "confirm"
    | "needsRefresh"
    | "confirmationKey"
    | "outstandingReviews"
    | "hasCommitment"
  >;
}) => {
  const { t } = useTranslation(["applicationIntake", "common"]);
  const { confirmation, error: failure, saved } = intake;
  useEventToast(saved, { tone: "success", message: t("intake.saved") });
  const error =
    confirmation && failure?.status === "conflict"
      ? t(intake.needsRefresh ? "intake.refreshReadError" : "intake.confirmationConflict")
      : intakeError(t, failure);

  return (
    <>
      <IntakeConfirmations intake={intake} error={error} />
    </>
  );
};

export const useIntakeRefreshToast = (
  intake: Pick<ApplicationIntakeController, "refreshError" | "refresh">,
) => {
  const { t } = useTranslation("applicationIntake");

  useToastWhile(
    intake.refreshError
      ? {
          tone: "warning",
          message: t(
            intake.refreshError === "read" ? "intake.refreshReadError" : "intake.refreshError",
          ),
          action: { label: t("intake.refresh"), onPress: () => void intake.refresh() },
        }
      : null,
  );
};
