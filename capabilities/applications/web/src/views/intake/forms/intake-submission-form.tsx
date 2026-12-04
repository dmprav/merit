import { useState } from "react";
import { useTranslation } from "react-i18next";

import { intakeContentSchema, intakeLimits } from "@merit/applications/domain";
import { FormTextField } from "@merit/forms";
import { ActionMenu } from "@merit/ui/action-menu";
import { Button } from "@merit/ui/button";
import { Icon } from "@merit/ui/icon";
import { Text } from "@merit/ui/text";

import { SubmittedPdfField } from "../submitted-pdf/submitted-pdf-field";
import { type SectionProps, useEditorForm, EditorFrame } from "./intake-editor-frame";
import styles from "./intake-form.module.css";

const submissionFormSchema = intakeContentSchema.pick({ answers: true, pdfs: true });

export const SubmissionForm = (props: SectionProps<"content">) => {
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
