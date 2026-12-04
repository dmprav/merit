import { useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { intakeContentSchema, intakeDetailsSchema, intakeLimits } from "@merit/applications/domain";
import { ContactPicker } from "@merit/contacts-web/contacts";
import { FormMoneyField, FormTextField } from "@merit/forms";
import { EditorLoading, EditorClose } from "@merit/ui/editor-loading";
import { SectionHeader } from "@merit/ui/section-header";

import { ApplicationDetails } from "../details/application-details";
import {
  type SectionProps,
  useEditorForm,
  EditorFrame,
  type EditorProps,
  sectionLabels,
} from "./intake-editor-frame";
import styles from "./intake-form.module.css";
import { SubmissionForm } from "./intake-submission-form";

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
