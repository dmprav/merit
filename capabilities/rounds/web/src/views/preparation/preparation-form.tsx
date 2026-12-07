import type { ReactNode, ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import {
  Form,
  FormActions,
  FormMoneyField,
  FormTextField,
  useForm,
  useTranslatedSchema,
} from "@merit/forms";
import { useFormat } from "@merit/i18n/format";
import { parseMoneyInput } from "@merit/money/input";
import {
  budgetChangeRequirements,
  roundPreparationLimits,
  type FundingRound,
} from "@merit/rounds/domain";
import { useToastWhile } from "@merit/ui/toast";

import {
  hasPreparationChanges,
  hasPreparationDraft,
  type PreparationDraft,
  type PreparationValues,
  type PreparationSectionDraft,
} from "../../controllers/preparation/preparation-state";
import { CriteriaFields } from "./criteria-fields";
import styles from "./preparation.module.css";

type FormSection = "purpose" | "criteria" | "budget";

type FormProps = {
  draft: PreparationDraft;
  round: Pick<FundingRound, "budget">;
  onChange: (draft: PreparationDraft) => void;
  onSave: (draft: PreparationDraft) => Promise<string | null>;
  onCancel: () => void;
  onDiscard?: () => void;
  inline?: boolean;
  onRefresh?: () => Promise<void>;
  needsRefresh?: boolean;
  afterFields?: ReactNode;
  conflictRevision?: number;
  isPending?: boolean;
  saveError?: string | null;
  budgetPreviouslySet?: boolean;
};

type SectionProps<S extends FormSection> = Omit<FormProps, "draft"> & {
  draft: PreparationSectionDraft<S>;
};

const usePreparationForm = <S extends FormSection>(
  props: SectionProps<S>,
  schema: z.ZodType<PreparationValues[S], PreparationValues[S]>,
  buildDraft: (value: PreparationValues[S]) => PreparationDraft,
) => {
  const { t } = useTranslation("roundPreparation");

  const { form, submission } = useForm<PreparationValues[S]>({
    defaultValues: props.draft.value,
    syncValues: true,
    schema: useTranslatedSchema(schema),
    onChange: (value) => props.onChange(buildDraft(value)),
    onSubmit: (value) => props.onSave(buildDraft(value)),
    submitErrorMessage: t("preparation.saveError"),
  });
  return {
    form,
    submission: {
      ...submission,
      isSubmitting: submission.isSubmitting || Boolean(props.isPending),
      error:
        (submission.error ?? props.saveError) === t("preparation.conflict")
          ? null
          : (submission.error ?? props.saveError ?? null),
    },
  };
};

// Purpose shows no draft status. Other sections keep the status region mounted (null) so the
// hint is announced when a change makes it appear.
const draftStatus = (section: FormProps["draft"]["section"], changed: boolean, hint: string) => {
  if (section === "purpose") {
    return undefined;
  }
  return changed ? hint : null;
};

const preparationFormAction = (
  { needsRefresh, conflictRevision, draft, onRefresh }: FormProps,
  save: ComponentProps<typeof Form>["submission"]["submit"],
) => {
  if (needsRefresh) {
    return {
      label: "preparation.refresh",
      warning: "preparation.refreshBeforeSave",
      identity: "read",
      submit: onRefresh ?? save,
    } as const;
  }
  if (conflictRevision !== undefined) {
    return {
      label: "preparation.replace",
      warning: "preparation.conflict",
      identity: conflictRevision,
      submit: save,
    } as const;
  }
  return {
    label: draft.section === "budget" ? "preparation.updateBudget" : "preparation.save",
    submit: save,
  } as const;
};

const PreparationFrame = (
  props: FormProps & {
    submission: ComponentProps<typeof Form>["submission"];
    children: ReactNode;
  },
) => {
  const {
    draft,
    submission,
    children,
    onCancel,
    onDiscard,
    inline = false,
    afterFields,
    isPending = false,
  } = props;
  const { t } = useTranslation("roundPreparation");
  const changed = hasPreparationDraft(draft);
  const action = preparationFormAction(props, submission.submit);
  useToastWhile(
    action.warning ? { tone: "warning", message: t(action.warning) } : null,
    action.identity,
  );
  return (
    <div className={styles.formFrame}>
      <Form
        submission={{ ...submission, submit: action.submit }}
        label={t(`preparation.edit.${draft.section}`)}
        scrollFields={!inline}
        submitOnModEnter
        actions={
          <FormActions
            submission={submission}
            discard={
              changed && onDiscard
                ? { label: t("preparation.discard"), onPress: onDiscard }
                : undefined
            }
            status={draftStatus(draft.section, changed, t("preparation.draftHint"))}
            onCancel={onCancel}
            cancelLabel={t(onDiscard || !changed ? "preparation.close" : "preparation.discard")}
            submitLabel={t(action.label)}
            submittingLabel={t("editor.saving")}
            isSubmitDisabled={(!hasPreparationChanges(draft) && !action.warning) || isPending}
          />
        }
      >
        <div className={styles.fields}>{children}</div>
        {afterFields}
      </Form>
    </div>
  );
};

const PurposeForm = (props: SectionProps<"purpose">) => {
  const { t } = useTranslation("roundPreparation");
  const { form, submission } = usePreparationForm(
    props,
    z.object({
      purpose: z
        .string()
        .refine(
          (value) => value.trim().length <= roundPreparationLimits.purposeLength,
          t("preparation.purposeTooLong"),
        ),
    }),
    (value) => ({ ...props.draft, value }),
  );

  return (
    <PreparationFrame {...props} submission={submission}>
      <form.Field name="purpose">
        {(field) => (
          <FormTextField
            field={field}
            label={t("round.purpose")}
            isLabelHidden={props.inline}
            multiline
            rows={10}
            autoFocus
            isReadOnly={submission.isSubmitting}
            maxLength={roundPreparationLimits.purposeLength}
          />
        )}
      </form.Field>
    </PreparationFrame>
  );
};

const CriteriaForm = (props: SectionProps<"criteria">) => {
  const { t } = useTranslation("roundPreparation");
  const { form, submission } = usePreparationForm(
    props,
    z.object({
      criteria: z
        .array(
          z.object({
            key: z.string(),
            id: z.uuid(),
            title: z
              .string()
              .refine(
                (value) =>
                  Boolean(value.trim()) &&
                  value.trim().length <= roundPreparationLimits.criterionTitleLength,
                t("preparation.criterionRequired"),
              ),
            description: z
              .string()
              .refine(
                (value) => value.trim().length <= roundPreparationLimits.criterionDescriptionLength,
                t("preparation.guidanceTooLong"),
              ),
          }),
        )
        .max(roundPreparationLimits.criteriaCount, t("preparation.criteriaLimit")),
    }),
    (value) => ({ ...props.draft, value }),
  );

  return (
    <PreparationFrame {...props} submission={submission}>
      <CriteriaFields form={form} isSubmitting={submission.isSubmitting} />
    </PreparationFrame>
  );
};

const BudgetForm = (props: SectionProps<"budget">) => {
  const { t } = useTranslation(["roundPreparation", "common"]);
  const { money } = useFormat();
  const { round, budgetPreviouslySet = false } = props;

  const { form, submission } = usePreparationForm(
    props,
    z.object({ amount: z.string(), reason: z.string() }).superRefine((value, context) => {
      const amount = parseMoneyInput(value.amount);
      if (value.amount.trim() && !amount) {
        context.addIssue({
          code: "custom",
          path: ["amount"],
          message: t("validation.amountFormat"),
        });
      }
      const { reasonRequired } = budgetChangeRequirements(
        round.budget,
        amount,
        budgetPreviouslySet,
      );
      if (reasonRequired && !value.reason.trim()) {
        context.addIssue({
          code: "custom",
          path: ["reason"],
          message: t("preparation.reasonRequired"),
        });
      }
      if (value.reason.trim().length > roundPreparationLimits.budgetReasonLength) {
        context.addIssue({
          code: "custom",
          path: ["reason"],
          message: t("preparation.reasonTooLong"),
        });
      }
    }),
    (value) => ({ ...props.draft, value }),
  );

  return (
    <PreparationFrame {...props} submission={submission}>
      <>
        <form.Field name="amount">
          {(field) => (
            <FormMoneyField
              field={field}
              precisionMessage={t("validation.amountPrecision")}
              label={t("preparation.amount")}
              description={t("preparation.currentBudget", {
                amount: round.budget === null ? t("preparation.notSet") : money(round.budget),
              })}
              prefix={{
                text: "€",
                label: t("common:euros"),
                isHidden: !field.state.value.trim(),
              }}
              autoFocus
              isReadOnly={submission.isSubmitting}
              maxLength={roundPreparationLimits.amountLength}
              placeholder={t("preparation.notSet")}
            />
          )}
        </form.Field>
        {(round.budget !== null || budgetPreviouslySet) && (
          <form.Subscribe selector={(state) => state.values.amount}>
            {(amount) => {
              const parsed = parseMoneyInput(amount);
              const { reasonRequired } = budgetChangeRequirements(
                round.budget,
                parsed,
                budgetPreviouslySet,
              );

              return (
                <form.Field name="reason">
                  {(field) => (
                    <FormTextField
                      field={field}
                      label={t("preparation.reason")}
                      multiline
                      rows={3}
                      isRequired={reasonRequired}
                      isReadOnly={submission.isSubmitting}
                      maxLength={roundPreparationLimits.budgetReasonLength}
                    />
                  )}
                </form.Field>
              );
            }}
          </form.Subscribe>
        )}
      </>
    </PreparationFrame>
  );
};

export const PreparationForm = (props: FormProps) => {
  const { draft } = props;
  const key = `${draft.section}/${draft.revision}`;
  switch (draft.section) {
    case "purpose":
      return <PurposeForm key={key} {...props} draft={draft} />;
    case "criteria":
      return <CriteriaForm key={key} {...props} draft={draft} />;
    case "budget":
      return <BudgetForm key={key} {...props} draft={draft} />;
    default:
      return null;
  }
};
