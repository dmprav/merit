import { useTranslation } from "react-i18next";

import {
  Form,
  FormActions,
  FormMoneyField,
  FormSelect,
  FormTextField,
  useForm,
  useTranslatedSchema,
} from "@merit/forms";
import { useFormat } from "@merit/i18n/format";
import { absolute, isNegative, fromMinorUnits } from "@merit/money";
import { parseMoneyInput } from "@merit/money/input";
import {
  recommendationPositions,
  recommendationLimits,
  previewRecommendation,
} from "@merit/recommendations/domain";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Stack } from "@merit/ui/layout";
import { Text } from "@merit/ui/text";
import { useToastWhile } from "@merit/ui/toast";

import type {
  RecommendationApplication,
  RecommendationRound,
  RecommendationDraft,
  SaveRecommendation,
} from "../../contracts/recommendations";
import type { RecommendationConflict } from "../../controllers/recommendations/use-recommendation";
import { recommendationFormSchema } from "./form-schema";
import { recommendationPositionKeys, recommendationSaveError } from "./messages";
import localStyles from "./recommendation-editor.module.css";

const zeroAllocation = fromMinorUnits(0n);

export type RecommendationFormProps = {
  application: RecommendationApplication;
  round: RecommendationRound;
  initialDraft: RecommendationDraft;
  conflict?: RecommendationConflict | null;
  onDraftChange: (draft: RecommendationDraft) => void;

  onSave: SaveRecommendation;
  close: (discard?: boolean) => Promise<void>;
};

const conflictLabels = {
  record_changed: { message: "editor.recordChanged", submit: "editor.replaceSaved" },
  basis_changed: { message: "editor.basisChanged", submit: "editor.saveForVersion" },
  refresh_required: { message: "editor.refreshRequired", submit: "editor.retryRefresh" },
} as const;

export const RecommendationForm = ({
  application,
  round,
  initialDraft,
  conflict = null,
  onDraftChange,
  onSave,
  close,
}: RecommendationFormProps) => {
  const { t } = useTranslation(["fundingRecommendations", "common"]);
  const { title } = application;
  const formSchema = recommendationFormSchema(t);

  const labels = conflict && conflictLabels[conflict.kind];
  useToastWhile(
    labels
      ? { tone: "warning", message: t(labels.message, { version: application.version }) }
      : null,
    conflict && conflict.kind + ":" + conflict.revision,
  );

  const { form, submission: saving } = useForm({
    defaultValues: initialDraft,
    syncValues: true,
    schema: useTranslatedSchema(formSchema),
    onChange: onDraftChange,
    submitErrorMessage: t("editor.saveError"),
    onSubmit: async (value) => {
      // Form validation does not apply schema transformations to submitted values.
      const failure = await onSave(formSchema.parse(value));
      if (!failure) {
        await close(true);
      }
      return recommendationSaveError(t, failure);
    },
  });

  const reading = conflict?.kind === "refresh_required";
  const submission = reading
    ? { submit: conflict.retry, isSubmitting: conflict.refreshing, error: null }
    : saving;

  return (
    <Form
      submitOnModEnter
      submission={submission}
      scrollFields
      label={t("editor.openFor", { title })}
      actions={
        <FormActions
          submission={submission}
          onCancel={() => void close()}
          cancelLabel={t("preparation.close")}
          discard={{ label: t("preparation.discard"), onPress: () => void close(true) }}
          submitLabel={t(labels?.submit ?? "editor.save", { version: application.version })}
          submittingLabel={t(reading ? "editor.loadingLatest" : "editor.saving")}
        />
      }
    >
      <Stack gap={5}>
        {application.intakeStatus === "in_preparation" && <p>{t("intake.fundingNotReady")}</p>}
        <AllocationFields form={form} />
        <form.Field name="reasoning">
          {(field) => (
            <FormTextField
              field={field}
              label={t("editor.reasoning")}
              multiline
              rows={6}
              isRequired
              maxLength={recommendationLimits.reasoningLength}
            />
          )}
        </form.Field>
        <RecommendationBudget form={form} application={application} round={round} />
      </Stack>
    </Form>
  );
};

type RecommendationFormModel = ReturnType<typeof useForm<RecommendationDraft>>["form"];

const AllocationFields = ({ form }: { form: RecommendationFormModel }) => {
  const { t } = useTranslation(["fundingRecommendations", "common"]);
  return (
    <div className={localStyles.allocationFields}>
      <form.Field name="position">
        {(field) => (
          <FormSelect
            field={field}
            label={t("editor.position")}
            isRequired
            autoFocus
            items={recommendationPositions.map((position) => ({
              id: position,
              label: t(recommendationPositionKeys[position]),
            }))}
          />
        )}
      </form.Field>
      <form.Subscribe selector={(state) => state.values.position}>
        {(position) =>
          position !== "Defer" && (
            <form.Field name="amount">
              {(field) => (
                <FormMoneyField
                  field={field}
                  label={t("editor.amount")}
                  isRequired
                  prefix={{ text: "€", label: t("common:euros") }}
                  precisionMessage={t("validation.amountPrecision")}
                  description={
                    position === "Fund with a condition" ? t("editor.conditionalHint") : undefined
                  }
                />
              )}
            </form.Field>
          )
        }
      </form.Subscribe>
    </div>
  );
};

const BudgetFigure = ({
  label,
  amount,
  isOver = false,
}: {
  label: string;
  amount: string;
  isOver?: boolean;
}) => (
  <DescriptionList layout="figures">
    <DescriptionListItem label={label}>
      <Text as="strong" variant={isOver ? "attention" : "emphasis"}>
        {amount}
      </Text>
    </DescriptionListItem>
  </DescriptionList>
);

const RecommendationBudget = ({
  form,
  application,
  round,
}: Pick<RecommendationFormProps, "application" | "round"> & { form: RecommendationFormModel }) => {
  const { t } = useTranslation(["fundingRecommendations", "common"]);
  const { money } = useFormat();
  const available = previewRecommendation(round, application, {
    position: "Defer",
    allocation: zeroAllocation,
  });
  return (
    <div className={localStyles.budgetContext}>
      <Stack gap={2}>
        <BudgetFigure
          label={t("editor.availableBefore")}
          amount={
            available.ok && available.totals.remaining !== null
              ? money(available.totals.remaining)
              : "—"
          }
        />
        {round.totals.withdrawnApplications > 0 && (
          <Text as="p" variant="caption">
            {t("editor.withdrawnNotCounted", { count: round.totals.withdrawnApplications })}
          </Text>
        )}
        <form.Subscribe selector={(state) => [state.values.position, state.values.amount] as const}>
          {([position, amount]) => {
            const allocation = position === "Defer" ? zeroAllocation : parseMoneyInput(amount);
            const preview =
              allocation === null
                ? null
                : previewRecommendation(round, application, {
                    position,
                    allocation,
                  });
            const over =
              preview?.ok &&
              preview.totals.remaining !== null &&
              isNegative(preview.totals.remaining);

            return (
              <div role="status" aria-label={t("editor.budgetPreview")}>
                <BudgetFigure
                  label={t(over ? "editor.previewOver" : "editor.previewRemaining")}
                  amount={
                    preview?.ok && preview.totals.remaining !== null
                      ? money(absolute(preview.totals.remaining))
                      : "—"
                  }
                  isOver={over}
                />
              </div>
            );
          }}
        </form.Subscribe>
      </Stack>
    </div>
  );
};
