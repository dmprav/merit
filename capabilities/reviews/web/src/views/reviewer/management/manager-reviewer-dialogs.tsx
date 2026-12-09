import { useTranslation } from "react-i18next";
import { z } from "zod";

import { Form, FormActions, FormDateField, FormDialog, FormTextField, useForm } from "@merit/forms";
import type { ReviewerSummary } from "@merit/reviews/api";
import { ConfirmationDialog } from "@merit/ui/confirmation-dialog";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Reading } from "@merit/ui/layout";

import type { ManagerError, ManagerWork, ReviewRequest } from "./manager-reviewer-types";
import { canRevoke } from "./reviewer-assignment";

export const RevokeAssignmentDialog = ({
  assignment,
  isOpen,
  onClose,
  errorKey,
  work,
}: {
  assignment: ReviewerSummary | null;
  isOpen: boolean;
  onClose: () => void;
  errorKey: ManagerError;
  work: ManagerWork;
}) => {
  const { t } = useTranslation("reviewer");
  return (
    <ConfirmationDialog
      title={t("revokeTitle", { name: assignment?.reviewer ?? "" })}
      description={t("revokeHelp")}
      cancelLabel={t("cancel")}
      confirmLabel={t("revoke")}
      intent="destructive"
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      isPending={work.pending}
      error={errorKey ? t(errorKey) : null}
      onConfirm={async () => {
        if (assignment && canRevoke(assignment) && (await work.manage(assignment, "cancel"))) {
          onClose();
        }
      }}
    />
  );
};

type DialogProps<T> = {
  work: ManagerWork;
  errorKey: ManagerError;
  isOpen: boolean;
  onClose: () => void;
} & T;

const useReviewerDialogForm = <Values,>(
  pending: boolean,
  errorKey: ManagerError,
  options: Omit<Parameters<typeof useForm<Values>>[0], "submitErrorMessage">,
) => {
  const { t } = useTranslation("reviewer");
  const { form, submission } = useForm({ ...options, submitErrorMessage: t("unavailable") });
  return {
    form,
    submission: {
      ...submission,
      isSubmitting: submission.isSubmitting || pending,
      error: errorKey ? t(errorKey) : submission.error,
    },
  };
};

export const InviteReviewerDialog = ({
  work,
  errorKey,
  request,
  isOpen,
  onClose,
  onSuccess,
}: DialogProps<{ request: ReviewRequest | null; onSuccess: (id: string) => void }>) => {
  const { t } = useTranslation("reviewer");
  const { form, submission: status } = useReviewerDialogForm(work.pending, errorKey, {
    defaultValues: { due: "" },
    schema: z.object({ due: z.union([z.literal(""), z.iso.date(t("dateInvalid"))]) }),
    onSubmit: async ({ due }) => {
      if (request && (await work.invite(request.id, due || null))) {
        onSuccess(request.id);
        onClose();
      }
      return null;
    },
  });
  return (
    <FormDialog
      title={t("invite")}
      context={request?.reviewer}
      trigger={null}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      isDismissDisabled={status.isSubmitting}
    >
      <Form
        label={t("invite")}
        submission={status}
        actions={
          <FormActions
            submission={status}
            onCancel={onClose}
            cancelLabel={t("cancel")}
            isSubmitDisabled={!request}
            submitLabel={t("invite")}
            submittingLabel={t("sending")}
          />
        }
      >
        <form.Field name="due">
          {(field) => <FormDateField field={field} label={t("due")} />}
        </form.Field>
      </Form>
    </FormDialog>
  );
};

export const ClearConflictDialog = ({
  canClear,
  work,
  errorKey,
  assignment,
  isOpen,
  onClose,
  onSuccess,
}: DialogProps<{
  assignment: ReviewerSummary | null;
  canClear: boolean;
  onSuccess: (id: string) => void;
}>) => {
  const { t } = useTranslation("reviewer");
  const { form, submission: status } = useReviewerDialogForm(work.pending, errorKey, {
    defaultValues: { resolution: "" },
    schema: z.object({ resolution: z.string().trim().min(1, t("resolutionRequired")).max(2000) }),
    onSubmit: async ({ resolution }) => {
      if (canClear && assignment && (await work.manage(assignment, "clear_conflict", resolution))) {
        onSuccess(assignment.id);
        onClose();
      }
      return null;
    },
  });
  return (
    <FormDialog
      title={t("clearConflict")}
      context={assignment?.reviewer}
      trigger={null}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      isDismissDisabled={status.isSubmitting}
    >
      <Form
        label={t("clearConflict")}
        submission={status}
        actions={
          <FormActions
            submission={status}
            onCancel={onClose}
            cancelLabel={t("cancel")}
            isSubmitDisabled={!canClear}
            submitLabel={t("clearConflict")}
            submittingLabel={t("working")}
          />
        }
      >
        {assignment?.conflict && (
          <DescriptionList>
            <DescriptionListItem label={t("reportedConflict")}>
              <Reading as="p">{assignment.conflict}</Reading>
            </DescriptionListItem>
          </DescriptionList>
        )}
        <p>{t("clearConflictHelp", { name: assignment?.reviewer ?? "" })}</p>
        <form.Field name="resolution">
          {(field) => (
            <FormTextField
              field={field}
              label={t("resolution")}
              isRequired
              multiline
              rows={3}
              maxLength={2000}
            />
          )}
        </form.Field>
      </Form>
    </FormDialog>
  );
};
