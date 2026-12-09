import { useEffect, useRef, type ReactNode, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import type { z } from "zod";

import { canEditIntakeContent, isWithdrawn, intakeLimits } from "@merit/applications/domain";
import { Form, FormActions, RetainedDraftNotice, useForm, useTranslatedSchema } from "@merit/forms";
import { Link } from "@merit/ui/link";
import { Text } from "@merit/ui/text";
import { TextField } from "@merit/ui/text-field";
import { useToastWhile } from "@merit/ui/toast";

import type {
  IntakeDraft,
  IntakeSection,
  IntakeValues,
  SectionDraft,
} from "../../../controllers/intake/intake-state";
import type { ApplicationIntakeController } from "../../../controllers/intake/use-application-intake";
import { intakeError } from "../messages";
import styles from "./intake-form.module.css";

export type EditorProps = { editor: ApplicationIntakeController["editor"]; onClose: () => void };

export type SectionProps<S extends IntakeSection> = EditorProps & { draft: SectionDraft<S> };

export const sectionLabels = {
  title: "intake.renameRecorded",
  metadata: "intake.editMetadata",
  content: "intake.editContent",
  details: "intake.editDetails",
} as const;

export const useEditorForm = <S extends IntakeSection>(
  { editor, draft, onClose }: SectionProps<S>,
  schema: z.ZodType<IntakeValues[S], IntakeValues[S]>,
  buildDraft: (value: IntakeValues[S]) => IntakeDraft,
) => {
  const { t } = useTranslation("applicationIntake");

  return useForm<IntakeValues[S]>({
    defaultValues: draft.value,
    schema: useTranslatedSchema(schema, (issue) => {
      if (issue.code === "custom" && issue.params?.reason === "invalid_requested_amount") {
        return t("intake.amountInvalid");
      }
      if (issue.code === "too_small" && issue.path?.[0] === "title") {
        return t("creation.titleRequired");
      }
      return undefined;
    }),
    onChange: (value) => editor.updateDraft(buildDraft(value)),
    onSubmit: async (value) => {
      const error = await editor.saveDraft(buildDraft(value), editor.conflictRevision);
      if (!error) {
        onClose();
      }
      return intakeError(t, error);
    },
    submitErrorMessage: t("intake.saveError"),
  });
};

const retainedDraftText = (draft: IntakeDraft, reason: string, noContactLabel: string) => {
  const parts: string[] = [];
  switch (draft.section) {
    case "title":
      parts.push(draft.value.title);
      break;
    case "metadata": {
      const contact =
        draft.value.contactId === null
          ? noContactLabel
          : draft.value.contactId
            ? draft.value.contactId
            : undefined;
      parts.push(
        [draft.value.applicant, draft.value.requested, draft.value.projectPeriod, contact]
          .filter(Boolean)
          .join("\n"),
      );
      break;
    }
    case "content":
      parts.push(
        draft.value.answers
          .map((answer) => [answer.question, answer.response].filter(Boolean).join("\n"))
          .join("\n\n"),
        ...(draft.value.pdfs ?? []).map((pdf) => pdf.filename),
      );
      break;
    case "details":
      parts.push(draft.value.summary);
      break;
    case "reason":
      break;
  }
  if (reason.trim()) {
    parts.push(reason.trim());
  }
  return parts.filter(Boolean).join("\n\n");
};

const RetainedIntakeNotice = ({
  editor,
  onClose,
}: {
  editor: EditorProps["editor"];
  onClose: () => void;
}) => {
  const { t } = useTranslation(["applicationIntake", "contacts"]);
  if (!editor.draft) {
    return null;
  }
  return (
    <RetainedDraftNotice
      autoFocus
      title={t(
        isWithdrawn(editor.application) ? "intake.withdrawnDraftTitle" : "intake.retainedTitle",
      )}
      message={t(
        isWithdrawn(editor.application) ? "intake.withdrawnDraft" : "intake.revisionUnavailable",
      )}
      textToCopy={retainedDraftText(editor.draft, editor.reason, t("contacts:noContact"))}
      isDisabled={editor.pending}
      onDiscard={() => {
        editor.discard();
        onClose();
      }}
    />
  );
};

const useConflictDismiss = (conflict: boolean, pending: boolean, onClose: () => void) => {
  const frameRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = frameRef.current;
    if (!element || !conflict) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !pending) {
        event.preventDefault();
        onClose();
      }
    };

    element.addEventListener("keydown", handleKeyDown);
    return () => element.removeEventListener("keydown", handleKeyDown);
  }, [conflict, pending, onClose]);

  return frameRef;
};

const intakeFormAction = (
  editor: EditorProps["editor"],
  save: ComponentProps<typeof Form>["submission"]["submit"],
  isRevision: boolean,
) => {
  if (editor.needsRefresh) {
    return {
      label: "intake.refresh",
      warning: "intake.refreshReadError",
      identity: "read",
      submit: editor.refresh,
    } as const;
  }
  if (editor.conflictRevision !== undefined) {
    return {
      label: "intake.replace",
      warning: "intake.conflict",
      identity: editor.conflictRevision,
      submit: save,
    } as const;
  }
  return {
    label: isRevision ? "intake.saveWorkingRevision" : "intake.save",
    submit: save,
  } as const;
};

const useIntakeFormFeedback = (
  editor: EditorProps["editor"],
  action: ReturnType<typeof intakeFormAction>,
) => {
  const { t } = useTranslation("applicationIntake");
  const unavailable =
    isWithdrawn(editor.application) ||
    (editor.section !== "details" &&
      !editor.awaitingTitleCorrection &&
      !canEditIntakeContent(editor.application, editor.workingRevision));
  useToastWhile(
    !unavailable && action.warning ? { tone: "warning", message: t(action.warning) } : null,
    action.identity,
  );
  return Boolean(editor.draft && editor.section && unavailable);
};

export const EditorFrame = ({
  editor,
  onClose,
  submission,
  children,
  disabled = false,
}: EditorProps & {
  submission: ComponentProps<typeof Form>["submission"];
  children: ReactNode;
  disabled?: boolean;
}) => {
  const { t } = useTranslation("applicationIntake");
  const { section, conflictRevision } = editor;
  const conflict = conflictRevision !== undefined;
  const isRevision = Boolean(editor.workingRevision) && section !== "details";
  const submitDisabled = disabled || editor.awaitingTitleCorrection;
  const frameRef = useConflictDismiss(conflict, editor.pending, onClose);

  const action = intakeFormAction(editor, submission.submit, isRevision);
  const retained = useIntakeFormFeedback(editor, action);
  if (retained) {
    return <RetainedIntakeNotice editor={editor} onClose={onClose} />;
  }

  const revisionHint =
    section === "metadata" ? "intake.workingDetailsHint" : "intake.workingDraftHint";
  return (
    <div ref={frameRef}>
      <Form
        label={t(sectionLabels[section ?? "details"])}
        submission={{
          ...submission,
          error: submission.error === t("intake.conflict") ? null : submission.error,
          submit: submitDisabled ? async () => {} : action.submit,
        }}
        scrollFields={false}
        submitOnModEnter
        stickyActions={section === "content"}
        actions={
          <FormActions
            submission={submission}
            discard={{
              label: t("preparation.discard"),
              onPress: () => {
                editor.discard();
                onClose();
              },
            }}
            onCancel={onClose}
            cancelLabel={t("preparation.close")}
            submitLabel={t(action.label)}
            submittingLabel={t("editor.saving")}
            isSubmitDisabled={submitDisabled || editor.pending}
          />
        }
      >
        <div className={styles.fields} data-submission={section === "content" || undefined}>
          {isRevision && (
            <Text as="p" variant="caption">
              {t(revisionHint)}{" "}
              <Link href="/docs/applications#revisions" target="_blank" rel="noopener noreferrer">
                {t("intake.revisionGuide")}
              </Link>
            </Text>
          )}
          {children}
          {isRevision && <RevisionReasonField editor={editor} />}
        </div>
      </Form>
    </div>
  );
};

const RevisionReasonField = ({ editor }: Pick<EditorProps, "editor">) => {
  const { t } = useTranslation("applicationIntake");
  return (
    <TextField
      name="reason"
      value={editor.reason}
      onChange={editor.changeReason}
      label={t("intake.reason")}
      multiline
      rows={3}
      maxLength={intakeLimits.reasonLength}
    />
  );
};
