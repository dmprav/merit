import { useRef, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { intakeContentSchema, intakeLimits } from "@merit/applications/domain";
import { FormTextField } from "@merit/forms";
import { ActionMenu } from "@merit/ui/action-menu";
import { Button } from "@merit/ui/button";
import { FieldGroup } from "@merit/ui/field-group";
import { Icon } from "@merit/ui/icon";

import { SubmittedPdfField } from "../submitted-pdf/submitted-pdf-field";
import { type SectionProps, useEditorForm, EditorFrame } from "./intake-editor-frame";

const submissionFormSchema = intakeContentSchema.pick({ answers: true, pdfs: true });

export const SubmissionForm = (props: SectionProps<"content">) => {
  const { t } = useTranslation(["applicationIntake", "common", "contacts"]);
  const { form, submission } = useEditorForm(props, submissionFormSchema, (value) => ({
    ...props.draft,
    value,
  }));
  const [uploading, setUploading] = useState(false);
  const upload = props.editor.pdfUpload;
  const sectionActions = useRef<(HTMLButtonElement | null)[]>([]);
  const addSection = useRef<HTMLButtonElement>(null);

  return (
    <EditorFrame {...props} submission={submission} disabled={uploading}>
      <form.Field name="answers" mode="array">
        {(field) => (
          <>
            {field.state.value.map((answer, index) => (
              <FieldGroup
                key={answer.questionId}
                legend={t("intake.section", { number: index + 1 })}
                actions={
                  <SubmissionSectionMenu
                    index={index}
                    count={field.state.value.length}
                    triggerRef={(button) => {
                      sectionActions.current[index] = button;
                    }}
                    onMove={(destination) => field.swapValues(index, destination)}
                    onRemove={() => {
                      const adjacent =
                        sectionActions.current[index + 1] ??
                        sectionActions.current[index - 1] ??
                        addSection.current;
                      field.removeValue(index);
                      requestAnimationFrame(() => {
                        if (document.activeElement === document.body) {
                          adjacent?.focus();
                        }
                      });
                    }}
                  />
                }
              >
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
              </FieldGroup>
            ))}
            <Button
              ref={addSection}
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

const SubmissionSectionMenu = ({
  index,
  count,
  triggerRef,
  onMove,
  onRemove,
}: {
  index: number;
  count: number;
  triggerRef: Ref<HTMLButtonElement>;
  onMove: (destination: number) => void;
  onRemove: () => void;
}) => {
  const { t } = useTranslation("applicationIntake");
  const label = t("intake.sectionActions", { number: index + 1 });
  return (
    <ActionMenu
      label={label}
      trigger={
        <Button ref={triggerRef} variant="quiet" iconOnly aria-label={label}>
          <Icon name="more" />
        </Button>
      }
      items={[
        ...(index > 0 ? [{ id: "up", label: t("intake.moveUp") }] : []),
        ...(index < count - 1 ? [{ id: "down", label: t("intake.moveDown") }] : []),
        { id: "remove", label: t("intake.remove") },
      ]}
      onAction={(action) => {
        if (action === "remove") {
          onRemove();
        } else {
          onMove(action === "up" ? index - 1 : index + 1);
        }
      }}
    />
  );
};
