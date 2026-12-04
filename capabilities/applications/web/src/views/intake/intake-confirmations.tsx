import { useState } from "react";
import { useTranslation } from "react-i18next";

import { intakeLimits, latestWithdrawalDate } from "@merit/applications/domain";
import { calendarDateSchema, todayCalendarDate } from "@merit/dates";
import { Button } from "@merit/ui/button";
import { ConfirmationDialog } from "@merit/ui/confirmation-dialog";
import { DateField } from "@merit/ui/date-field";
import { DialogContent, ModalDialog } from "@merit/ui/dialog";
import { Inline } from "@merit/ui/layout";
import { TextField } from "@merit/ui/text-field";

import type { ApplicationIntakeController } from "../../controllers/intake/use-application-intake";

export const IntakeConfirmations = ({
  intake,
  error,
}: {
  intake: Pick<
    ApplicationIntakeController,
    | "application"
    | "confirmation"
    | "setConfirmation"
    | "pending"
    | "confirm"
    | "needsRefresh"
    | "confirmationKey"
    | "outstandingReviews"
    | "hasCommitment"
  >;
  error: string | null;
}) => {
  const { t } = useTranslation(["applicationIntake", "common"]);
  const { application, confirmation, setConfirmation } = intake;
  const shared = {
    application,
    pending: intake.pending,
    needsRefresh: intake.needsRefresh,
    error,
    onClose: () => setConfirmation(null),
    onConfirm: intake.confirm,
  };

  return (
    <>
      <WithdrawDialog
        key={`withdraw-${intake.confirmationKey}`}
        {...shared}
        isOpen={confirmation === "withdraw"}
        outstandingReviews={intake.outstandingReviews}
        hasCommitment={intake.hasCommitment}
      />
      <ReinstateDialog
        key={`reinstate-${intake.confirmationKey}`}
        {...shared}
        isOpen={confirmation === "reinstate"}
      />
      <ConfirmationDialog
        title={t(confirmation === "delete" ? "intake.delete" : "intake.discardRevision")}
        description={t(
          confirmation === "delete" ? "intake.deleteDescription" : "intake.discardDescription",
          { title: application.title },
        )}
        cancelLabel={t("common:cancel")}
        confirmLabel={t(
          intake.needsRefresh
            ? "intake.refresh"
            : confirmation === "delete"
              ? "intake.delete"
              : "intake.discardRevision",
        )}
        intent="destructive"
        isOpen={confirmation === "delete" || confirmation === "discard_revision"}
        onOpenChange={(value) => {
          if (!value) {
            setConfirmation(null);
          }
        }}
        isPending={intake.pending}
        error={error}
        onConfirm={() => void intake.confirm()}
      />
    </>
  );
};

type ReasonDialogProps = {
  isOpen: boolean;
  application: ApplicationIntakeController["application"];
  pending: boolean;
  needsRefresh: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: ApplicationIntakeController["confirm"];
};

/** A required, multiline reason field that reports its own emptiness, like the reviewer dialogs. */
const useReason = () => {
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);

  return {
    reason,
    missing,
    setReason: (value: string) => {
      setReason(value);
      setMissing(false);
    },
    /** True when the reason is present; otherwise shows its required error. */
    check: () => {
      setMissing(!reason.trim());
      return Boolean(reason.trim());
    },
  };
};

const ReasonField = ({
  label,
  errorMessage,
  state,
}: {
  label: string;
  errorMessage: string;
  state: ReturnType<typeof useReason>;
}) => (
  <TextField
    label={label}
    isRequired
    multiline
    maxLength={intakeLimits.reasonLength}
    value={state.reason}
    onChange={state.setReason}
    isInvalid={state.missing}
    errorMessage={errorMessage}
  />
);

const useWithdrawalDate = () => {
  const { t } = useTranslation("applicationIntake");
  const [date, setDate] = useState(todayCalendarDate);
  const [problem, setProblem] = useState<
    "intake.withdrawalDateInvalid" | "intake.withdrawalDateFuture" | null
  >(null);

  return {
    date,
    error: problem ? t(problem) : undefined,
    change: (value: string) => {
      setDate(value);
      setProblem(null);
    },
    /** True when the date can be sent; otherwise shows its error. */
    check: () => {
      const error = !calendarDateSchema.safeParse(date).success
        ? "intake.withdrawalDateInvalid"
        : date > latestWithdrawalDate(new Date().toISOString())
          ? "intake.withdrawalDateFuture"
          : null;
      setProblem(error);
      return error === null;
    },
  };
};

/** A funded decision blocks withdrawal, so explain the next step instead of offering the form. */
const WithdrawBlockedDialog = ({
  application,
  isOpen,
  onClose,
}: Pick<ReasonDialogProps, "application" | "isOpen" | "onClose">) => {
  const { t } = useTranslation("applicationIntake");

  return (
    <ModalDialog
      title={t("intake.withdrawFor", { title: application.title })}
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
    >
      {({ close }) => (
        <DialogContent
          footer={
            <Inline justify="end">
              <Button variant="secondary" autoFocus onPress={close}>
                {t("intake.close")}
              </Button>
            </Inline>
          }
        >
          <p>{t("intake.hasCommitment")}</p>
        </DialogContent>
      )}
    </ModalDialog>
  );
};

const WithdrawDialog = ({
  application,
  outstandingReviews,
  hasCommitment,
  ...props
}: ReasonDialogProps & { outstandingReviews: number; hasCommitment: boolean }) =>
  hasCommitment ? (
    <WithdrawBlockedDialog
      application={application}
      isOpen={props.isOpen}
      onClose={props.onClose}
    />
  ) : (
    <WithdrawForm application={application} outstandingReviews={outstandingReviews} {...props} />
  );

const WithdrawForm = ({
  application,
  outstandingReviews,
  pending,
  needsRefresh,
  error,
  onClose,
  onConfirm,
  isOpen,
}: ReasonDialogProps & { outstandingReviews: number }) => {
  const { t } = useTranslation(["applicationIntake", "common"]);
  const date = useWithdrawalDate();
  const reason = useReason();
  const description = [
    t("intake.withdrawDescription"),
    outstandingReviews > 0 && t("intake.withdrawClosesReviews", { count: outstandingReviews }),
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <ConfirmationDialog
      title={t("intake.withdrawFor", { title: application.title })}
      description={description}
      cancelLabel={t("common:cancel")}
      confirmLabel={t(needsRefresh ? "intake.refresh" : "intake.withdraw")}
      intent="destructive"
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      isPending={pending}
      error={error}
      onConfirm={() => {
        if (needsRefresh) {
          void onConfirm();
          return;
        }
        // Check both fields so every problem shows at once.
        const valid = [date.check(), reason.check()].every(Boolean);
        if (valid) {
          void onConfirm({ withdrawnOn: date.date, reason: reason.reason });
        }
      }}
    >
      <DateField
        label={t("intake.withdrawalDate")}
        value={date.date}
        onChange={date.change}
        isRequired
        isInvalid={date.error !== undefined}
        errorMessage={date.error}
      />
      <ReasonField
        label={t("intake.withdrawalReason")}
        errorMessage={t("intake.withdrawalReasonRequired")}
        state={reason}
      />
    </ConfirmationDialog>
  );
};

const ReinstateDialog = ({
  isOpen,
  application,
  pending,
  needsRefresh,
  error,
  onClose,
  onConfirm,
}: ReasonDialogProps) => {
  const { t } = useTranslation(["applicationIntake", "common"]);
  const reason = useReason();

  return (
    <ConfirmationDialog
      title={t("intake.reinstateFor", { title: application.title })}
      description={t("intake.reinstateDescription")}
      cancelLabel={t("common:cancel")}
      confirmLabel={t(needsRefresh ? "intake.refresh" : "intake.reinstate")}
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      isPending={pending}
      error={error}
      onConfirm={() =>
        needsRefresh
          ? void onConfirm()
          : reason.check() && void onConfirm({ reason: reason.reason })
      }
    >
      <ReasonField
        label={t("intake.reinstateReason")}
        errorMessage={t("intake.reinstateReasonRequired")}
        state={reason}
      />
    </ConfirmationDialog>
  );
};
