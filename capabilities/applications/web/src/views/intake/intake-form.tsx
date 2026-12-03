import { useEffect, useRef, useState, type ReactNode, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import {
  canEditIntakeContent,
  isWithdrawn,
  intakeContentSchema,
  intakeDetailsSchema,
  intakeLimits,
} from "@merit/applications/domain";
import { ContactPicker } from "@merit/contacts-web/contacts";
import {
  Form,
  FormActions,
  FormMoneyField,
  FormTextField,
  RetainedDraftNotice,
  useForm,
  useTranslatedSchema,
} from "@merit/forms";
import { ActionMenu } from "@merit/ui/action-menu";
import { Button } from "@merit/ui/button";
import { EditorLoading, EditorClose } from "@merit/ui/editor-loading";
import { Icon } from "@merit/ui/icon";
import { Link } from "@merit/ui/link";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";
import { TextField } from "@merit/ui/text-field";
import { useToastWhile } from "@merit/ui/toast";

import type {
  IntakeDraft,
  IntakeSection,
  IntakeValues,
  SectionDraft,
} from "../../controllers/intake/intake-state";
import type { ApplicationIntakeController } from "../../controllers/intake/use-application-intake";
import { ApplicationDetails } from "./details/application-details";
import styles from "./intake-form.module.css";
import { intakeError } from "./messages";
import { SubmittedPdfField } from "./submitted-pdf/submitted-pdf-field";

type EditorProps = { editor: ApplicationIntakeController["editor"]; onClose: () => void };

type SectionProps<S extends IntakeSection> = EditorProps & { draft: SectionDraft<S> };

const sectionLabels = {
  title: "intake.renameRecorded",
  metadata: "intake.editMetadata",
  content: "intake.editContent",
  details: "intake.editDetails",
} as const;

const useEditorForm = <S extends IntakeSection>(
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
      !canEditIntakeContent(editor.application, editor.workingRevision));
  useToastWhile(
    !unavailable && action.warning ? { tone: "warning", message: t(action.warning) } : null,
    action.identity,
  );
  return Boolean(editor.draft && editor.section && unavailable);
};

const EditorFrame = ({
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
          submit: disabled ? async () => {} : action.submit,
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
            isSubmitDisabled={disabled || editor.pending}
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

const TitleForm = (props: SectionProps<"title">) => {
  const { t } = useTranslation(["applicationIntake", "common", "contacts"]);
  const { form, submission } = useEditorForm(
    props,
    intakeContentSchema.pick({ title: true }),
    (value) => ({ ...props.draft, value }),
  );

  return (
    <EditorFrame {...props} submission={submission}>
      <form.Field name="title">
        {(field) => (
          <FormTextField
            field={field}
            label={t("intake.projectTitle")}
            isRequired
            maxLength={intakeLimits.titleLength}
            autoFocus
          />
        )}
      </form.Field>
    </EditorFrame>
  );
};

const MetadataForm = (props: SectionProps<"metadata">) => {
  const { t } = useTranslation(["applicationIntake", "common", "contacts"]);
  const [contactEditorOpen, setContactEditorOpen] = useState(false);
  const application = props.editor.application;
  const workspaceSlug = props.editor.workspaceSlug;

  const { form, submission } = useEditorForm(
    props,
    intakeContentSchema.pick({ applicant: true, requested: true }).extend({
      projectPeriod: intakeContentSchema.shape.projectPeriod.unwrap(),
      contactId: z.string().nullable().optional(),
    }),
    (value) => ({ ...props.draft, value }),
  );

  return (
    <EditorFrame {...props} submission={submission} disabled={contactEditorOpen}>
      <ApplicationDetails
        application={application}
        fields={{
          applicant: (
            <div className={styles.detailField}>
              <form.Field name="applicant">
                {(field) => (
                  <FormTextField
                    field={field}
                    isLabelHidden
                    label={t("intake.applicant")}
                    maxLength={intakeLimits.applicantLength}
                    autoFocus
                  />
                )}
              </form.Field>
            </div>
          ),
          contact: (
            <div className={styles.detailField}>
              <form.Field name="contactId">
                {(field) => (
                  <ContactPicker
                    workspaceSlug={workspaceSlug}
                    value={
                      field.state.value === undefined
                        ? (application.contactId ?? null)
                        : field.state.value
                    }
                    onChange={field.handleChange}
                    onBlur={field.handleBlur}
                    label={t("intake.contact")}
                    isLabelHidden
                    onEditorOpenChange={setContactEditorOpen}
                  />
                )}
              </form.Field>
            </div>
          ),
          projectPeriod: (
            <div className={styles.detailField}>
              <form.Field name="projectPeriod">
                {(field) => (
                  <FormTextField
                    field={{
                      name: field.name,
                      state: { ...field.state, value: field.state.value ?? "" },
                      handleChange: field.handleChange,
                      handleBlur: field.handleBlur,
                    }}
                    isLabelHidden
                    label={t("evidence.projectPeriod")}
                    maxLength={intakeLimits.projectPeriodLength}
                  />
                )}
              </form.Field>
            </div>
          ),
          requested: (
            <div className={styles.detailField}>
              <form.Field name="requested">
                {(field) => (
                  <FormMoneyField
                    field={field}
                    precisionMessage={t("intake.amountPrecision")}
                    isLabelHidden
                    label={t("intake.requested")}
                    placeholder={t("intake.notKnown")}
                    prefix={{
                      text: "€",
                      label: t("common:euros"),
                      isHidden: !field.state.value.trim(),
                    }}
                  />
                )}
              </form.Field>
            </div>
          ),
        }}
      />
    </EditorFrame>
  );
};

const submissionFormSchema = intakeContentSchema.pick({ answers: true, pdfs: true });

const SubmissionForm = (props: SectionProps<"content">) => {
  const { t } = useTranslation(["applicationIntake", "common", "contacts"]);
  const { form, submission } = useEditorForm(props, submissionFormSchema, (value) => ({
    ...props.draft,
    value,
  }));
  const [uploading, setUploading] = useState(false);
  const upload = props.editor.pdfUpload;

  return (
    <EditorFrame {...props} submission={submission} disabled={uploading}>
      <form.Field name="answers" mode="array">
        {(field) => (
          <>
            {field.state.value.map((answer, index) => (
              <fieldset
                key={answer.questionId}
                className={styles.section}
                aria-label={t("intake.section", { number: index + 1 })}
              >
                <div className={styles.sectionHeading}>
                  <Text variant="caption">{t("intake.section", { number: index + 1 })}</Text>
                  <ActionMenu
                    label={t("intake.sectionActions", { number: index + 1 })}
                    trigger={
                      <Button
                        variant="quiet"
                        iconOnly
                        aria-label={t("intake.sectionActions", { number: index + 1 })}
                      >
                        <Icon name="more" />
                      </Button>
                    }
                    items={[
                      ...(index > 0 ? [{ id: "up", label: t("intake.moveUp") }] : []),
                      ...(index < field.state.value.length - 1
                        ? [{ id: "down", label: t("intake.moveDown") }]
                        : []),
                      { id: "remove", label: t("intake.remove") },
                    ]}
                    onAction={(action) => {
                      if (action === "remove") {
                        field.removeValue(index);
                      } else {
                        field.swapValues(index, action === "up" ? index - 1 : index + 1);
                      }
                    }}
                  />
                </div>
                <form.Field name={`answers[${index}].question`}>
                  {(heading) => (
                    <FormTextField
                      field={heading}
                      label={t("intake.heading")}
                      autoFocus={index === 0}
                      maxLength={intakeLimits.questionLength}
                    />
                  )}
                </form.Field>
                <form.Field name={`answers[${index}].response`}>
                  {(body) => (
                    <FormTextField
                      field={body}
                      label={t("intake.body")}
                      multiline
                      rows={6}
                      maxLength={intakeLimits.responseLength}
                    />
                  )}
                </form.Field>
              </fieldset>
            ))}
            <Button
              variant="quiet"
              alignment="start"
              isDisabled={field.state.value.length >= intakeLimits.answersCount}
              onPress={() =>
                field.pushValue({ questionId: crypto.randomUUID(), question: "", response: "" })
              }
            >
              <Icon name="add" />
              {t("intake.addSection")}
            </Button>
          </>
        )}
      </form.Field>
      {upload && (
        <form.Field name="pdfs">
          {(field) => (
            <SubmittedPdfField
              upload={upload}
              value={field.state.value}
              onChange={field.handleChange}
              onPendingChange={setUploading}
            />
          )}
        </form.Field>
      )}
    </EditorFrame>
  );
};

const SummaryForm = (props: SectionProps<"details">) => {
  const { t } = useTranslation(["applicationIntake", "common", "contacts"]);
  const { form, submission } = useEditorForm(
    props,
    intakeDetailsSchema.pick({ summary: true }),
    (value) => ({ ...props.draft, value }),
  );

  return (
    <EditorFrame {...props} submission={submission}>
      <form.Field name="summary">
        {(field) => (
          <FormTextField
            field={field}
            label={t("intake.staffSummary")}
            multiline
            rows={5}
            autoFocus
            maxLength={intakeLimits.summaryLength}
          />
        )}
      </form.Field>
    </EditorFrame>
  );
};

export const IntakeForm = (props: EditorProps) => {
  const { t } = useTranslation("applicationIntake");
  const draft = props.editor.draft;
  if (!props.editor.ready || !draft) {
    return (
      <div>
        <SectionHeader level={3} title={t(sectionLabels[props.editor.section ?? "details"])} />
        <EditorLoading />
        <EditorClose label={t("preparation.close")} onClose={props.onClose} />
      </div>
    );
  }

  const key = `${draft.section}:${draft.revision}`;
  switch (draft.section) {
    case "title":
      return <TitleForm key={key} {...props} draft={draft} />;
    case "metadata":
      return <MetadataForm key={key} {...props} draft={draft} />;
    case "content":
      return <SubmissionForm key={key} {...props} draft={draft} />;
    case "details":
      return <SummaryForm key={key} {...props} draft={draft} />;
    case "reason":
      return null;
  }
};
