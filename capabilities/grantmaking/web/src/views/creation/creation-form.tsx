import { useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import type { PdfUpload } from "@merit/applications-web/contracts";
import { SubmittedPdfField } from "@merit/applications-web/intake";
import { intakeContentSchema, intakeLimits } from "@merit/applications/domain";
import { calendarDateInputSchema } from "@merit/dates";
import {
  Form,
  FormActions,
  FormDateField,
  FormMoneyField,
  FormSelect,
  FormTextField,
  useForm,
  useTranslatedSchema,
} from "@merit/forms";
import { parseMoneyInput } from "@merit/money/input";
import { roundPreparationLimits } from "@merit/rounds/domain";

import type { CreationDraft, CreationRound, CreationTarget } from "../../contracts/creation";
import styles from "./creation-composer.module.css";

type CreationFormProps = {
  titleId?: string;
  draft: CreationDraft;
  pdfUpload?: PdfUpload;
  pdfUploadForRound?: (roundId: string) => PdfUpload;
  target: CreationTarget;
  onChange: (draft: CreationDraft) => void;
  onDiscard: () => void;
  onClose: () => void;
  onSave: (draft: CreationDraft) => Promise<string | null>;
};

export const CreationForm = (props: CreationFormProps) => {
  const { titleId, pdfUpload, pdfUploadForRound, target, onClose, onDiscard } = props;
  const { t } = useTranslation(["fundingRounds", "common"]);
  const { form, submission, isRound, limits, titleLabel, bodyLabel, label } =
    useCreationForm(props);
  const [uploading, setUploading] = useState(false);
  const rounds = target.kind === "workspaceApplication" ? target.rounds : null;
  // Choosing the round first leaves the title as the first thing to type.
  const [focusRound] = useState(() => rounds !== null && !props.draft.roundId);

  const bodyField = (
    <form.Field name="body">
      {(field) => (
        <FormTextField field={field} label={bodyLabel} multiline rows={3} maxLength={limits.body} />
      )}
    </form.Field>
  );

  const pdfField = (upload: PdfUpload) => (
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
  );

  return (
    <Form
      label={label}
      submission={uploading ? { ...submission, submit: async () => {} } : submission}
      actions={
        <FormActions
          submission={submission}
          onCancel={onClose}
          cancelLabel={t("preparation.close")}
          discard={{ label: t("creation.discard"), onPress: onDiscard }}
          isSubmitDisabled={uploading}
          submitLabel={t(isRound ? "preparation.create" : "intake.add")}
          submittingLabel={t("preparation.creating")}
        />
      }
    >
      <div className={styles.fields}>
        {rounds && (
          <form.Field name="roundId">
            {(field) => (
              <form.Subscribe selector={(state) => Boolean(state.values.pdfs?.length)}>
                {(hasPdfs) => (
                  <RoundSelect
                    field={field}
                    rounds={rounds}
                    locked={hasPdfs}
                    autoFocus={focusRound}
                  />
                )}
              </form.Subscribe>
            )}
          </form.Field>
        )}
        <form.Field name="title">
          {(field) => (
            <FormTextField
              id={titleId}
              field={field}
              label={titleLabel}
              autoFocus={!focusRound}
              isRequired
              maxLength={limits.title}
            />
          )}
        </form.Field>
        {isRound && bodyField}
        <PropertyFields form={form} isRound={isRound} amountLimit={limits.amount} />
        {!isRound && bodyField}
        {!isRound && pdfUpload && pdfField(pdfUpload)}
        {rounds && pdfUploadForRound && (
          <form.Subscribe selector={(state) => state.values.roundId}>
            {(roundId) => roundId && pdfField(pdfUploadForRound(roundId))}
          </form.Subscribe>
        )}
      </div>
    </Form>
  );
};

type CreationFormApi = ReturnType<typeof useCreationForm>["form"];

const PropertyFields = ({
  form,
  isRound,
  amountLimit,
}: {
  form: CreationFormApi;
  isRound: boolean;
  amountLimit: number;
}) => {
  const { t } = useTranslation(["fundingRounds", "common"]);

  return (
    <div className={styles.properties}>
      {!isRound && (
        <form.Field name="applicant">
          {(field) => (
            <FormTextField
              field={field}
              label={t("intake.applicant")}
              maxLength={intakeLimits.applicantLength}
            />
          )}
        </form.Field>
      )}
      <form.Field name="amount">
        {(field) => (
          <FormMoneyField
            field={field}
            precisionMessage={t("validation.amountPrecision")}
            label={t(isRound ? "creation.budget" : "intake.requested")}
            maxLength={amountLimit}
            placeholder={t(isRound ? "preparation.notSet" : "intake.notKnown")}
            prefix={{
              text: "€",
              label: t("common:euros"),
              isHidden: !field.state.value.trim(),
            }}
          />
        )}
      </form.Field>
      {isRound && (
        <form.Field name="meetingDate">
          {(field) => <FormDateField field={field} label={t("round.committeeDate")} />}
        </form.Field>
      )}
    </div>
  );
};

/** Staged PDFs belong to the round they were staged against, so they hold the round in place. */
const RoundSelect = ({
  field,
  rounds,
  locked,
  autoFocus,
}: {
  field: ComponentProps<typeof FormSelect<string>>["field"];
  rounds: readonly CreationRound[];
  locked: boolean;
  autoFocus: boolean;
}) => {
  const { t } = useTranslation("fundingRounds");

  return (
    <FormSelect
      field={field}
      label={t("rounds.round")}
      description={locked ? t("creation.roundLocked") : undefined}
      placeholder={t("creation.chooseRound")}
      isRequired
      isDisabled={locked}
      autoFocus={autoFocus}
      items={rounds.map((round) => ({ id: round.id, label: round.title }))}
    />
  );
};

const useCreationForm = ({
  draft,
  target,
  onChange,
  onSave,
}: Pick<CreationFormProps, "draft" | "target" | "onChange" | "onSave">) => {
  const { t } = useTranslation(["fundingRounds", "common"]);
  const isRound = target.kind === "round";
  const isWorkspace = target.kind === "workspaceApplication";
  const limits = isRound
    ? {
        title: roundPreparationLimits.titleLength,
        body: roundPreparationLimits.purposeLength,
        amount: roundPreparationLimits.amountLength,
      }
    : {
        title: intakeLimits.titleLength,
        body: intakeLimits.responseLength,
        amount: intakeLimits.amountLength,
      };
  const titleLabel = t(isRound ? "preparation.name" : "intake.projectTitle");
  const bodyLabel = t(isRound ? "round.purpose" : "intake.material");
  const label = t(isRound ? "preparation.create" : "intake.add");

  const { form, submission } = useForm({
    defaultValues: { ...draft, roundId: draft.roundId ?? "" },
    schema: useTranslatedSchema(
      z.object({
        pdfs: intakeContentSchema.shape.pdfs,
        roundId: isWorkspace ? z.string().min(1, t("creation.roundRequired")) : z.string(),
        requestId: z.string(),
        title: z
          .string()
          .trim()
          .min(1, t(isRound ? "preparation.titleRequired" : "creation.titleRequired"))
          .max(limits.title),
        body: z.string().trim().max(limits.body),
        amount: z
          .string()
          .trim()
          .max(limits.amount)
          .refine(
            (value) => !value || parseMoneyInput(value) !== null,
            t("validation.amountFormat"),
          ),
        meetingDate: z
          .string()
          .refine(
            (value) => !value || calendarDateInputSchema.safeParse(value).success,
            t("preparation.dateInvalid"),
          ),
        applicant: z.string().trim().max(intakeLimits.applicantLength),
      }),
    ),
    onChange: ({ roundId, ...values }) => onChange(roundId ? { ...values, roundId } : values),
    onSubmit: ({ roundId, ...values }) => onSave(roundId ? { ...values, roundId } : values),
    submitErrorMessage: t("creation.saveError"),
  });

  return { form, submission, isRound, limits, titleLabel, bodyLabel, label };
};
