import { useTranslation } from "react-i18next";

import {
  commitsFunding,
  decisionLimits,
  decisionOutcomes,
  type DecisionVersion,
} from "@merit/decisions/domain";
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
import { useFormat } from "@merit/i18n/format";
import { Reading, Stack } from "@merit/ui/layout";
import { Panel } from "@merit/ui/panel";
import { Text } from "@merit/ui/text";
import { useToastWhile } from "@merit/ui/toast";

import type {
  DecisionApplication,
  DecisionRound,
  DecisionDraft,
  SaveDecision,
} from "../../contracts/decisions";
import type { DecisionConflict } from "../../controllers/decisions/use-decision";
import { DecisionBudget } from "./decision-budget";
import localStyles from "./decision-editor.module.css";
import { decisionFormSchema } from "./form-schema";
import {
  decisionError,
  decisionOutcomeKeys,
  decisionSaveError,
  recommendationPositionKeys,
} from "./messages";

export type DecisionFormProps = {
  application: DecisionApplication;
  round: DecisionRound;
  versions: readonly DecisionVersion[];
  initialDraft: DecisionDraft;
  conflict?: DecisionConflict | null;
  onDraftChange: (draft: DecisionDraft) => void;

  onSave: SaveDecision;
  close: (discard?: boolean) => Promise<void>;
};

const conflictLabels = {
  record_changed: { message: "editor.recordChanged", submit: "editor.recordAmended" },
  refresh_required: { message: "editor.refreshRequired", submit: "editor.retryRefresh" },
} as const;

const useConflictSubmitLabel = (conflict: DecisionConflict | null) => {
  const { t } = useTranslation("committeeDecisions");
  const labels = conflict && conflictLabels[conflict.kind];
  useToastWhile(
    labels ? { tone: "warning", message: t(labels.message) } : null,
    conflict && conflict.kind + ":" + conflict.revision,
  );
  return t(labels?.submit ?? "editor.save");
};

export const DecisionForm = ({
  application,
  round,
  versions,
  initialDraft,
  conflict = null,
  onDraftChange,
  onSave,
  close,
}: DecisionFormProps) => {
  const { t } = useTranslation(["committeeDecisions", "common"]);
  const { money } = useFormat();
  const amending = versions.length > 0;
  const formSchema = decisionFormSchema(t, versions[0]?.decision ?? null);

  const submitLabel = useConflictSubmitLabel(conflict);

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
      return decisionSaveError(t, failure, money);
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
      label={t("section.recordFor", { title: application.title })}
      actions={
        <FormActions
          submission={submission}
          onCancel={() => void close()}
          cancelLabel={t("editor.cancel")}
          discard={{ label: t("editor.discard"), onPress: () => void close(true) }}
          submitLabel={submitLabel}
          submittingLabel={t(reading ? "editor.loadingLatest" : "editor.saving")}
        />
      }
    >
      <Stack gap={5}>
        {application.intakeStatus === "in_preparation" && (
          <p>{t("validation.applicationNotReady")}</p>
        )}
        <RecommendationComparison application={application} />
        <OutcomeFields form={form} />
        <JustificationFields form={form} amending={amending} />
        <DecisionBudget
          form={form}
          round={round}
          versions={versions}
          // The save error already says the round has no budget; say it once.
          isBudgetErrorShown={submission.error === decisionError(t, "budget_required")}
        />
        <Text as="p" variant="caption">
          {t("editor.recordedByNote")}
        </Text>
      </Stack>
    </Form>
  );
};

type DecisionFormModel = ReturnType<typeof useForm<DecisionDraft>>["form"];

const JustificationFields = ({
  form,
  amending,
}: {
  form: DecisionFormModel;
  amending: boolean;
}) => {
  const { t } = useTranslation("committeeDecisions");
  return (
    <>
      <form.Field name="reason">
        {(field) => (
          <FormTextField
            field={field}
            label={t("editor.reason")}
            multiline
            rows={6}
            isRequired
            maxLength={decisionLimits.reasonLength}
          />
        )}
      </form.Field>
      <form.Field name="decidedBy">
        {(field) => (
          <FormTextField
            field={field}
            label={t("editor.decidedBy")}
            description={t("editor.decidedByHint")}
            isRequired
            maxLength={decisionLimits.decidedByLength}
          />
        )}
      </form.Field>
      <form.Field name="decisionDate">
        {(field) => <FormDateField field={field} label={t("editor.decisionDate")} isRequired />}
      </form.Field>
      {amending && (
        <form.Field name="changeExplanation">
          {(field) => (
            <FormTextField
              field={field}
              label={t("editor.changeExplanation")}
              description={t("editor.changeExplanationHint")}
              multiline
              rows={3}
              isRequired
              maxLength={decisionLimits.changeExplanationLength}
            />
          )}
        </form.Field>
      )}
    </>
  );
};

const RecommendationComparison = ({ application }: { application: DecisionApplication }) => {
  const { t } = useTranslation("committeeDecisions");
  const { money } = useFormat();
  const recommendation = application.managerRecommendation;
  return (
    <Panel as="section" aria-label={t("comparison.title")}>
      <Stack gap={2}>
        <Text as="p" variant="caption">
          {t("comparison.title")}
        </Text>
        {recommendation ? (
          <>
            <Text as="p" variant="emphasis">
              {t(recommendationPositionKeys[recommendation.position])}
              {recommendation.position !== "Defer" &&
                ` · ${t("comparison.amount", { amount: money(recommendation.allocation) })}`}
            </Text>
            <Reading prose={false} as="p">
              {recommendation.reasoning}
            </Reading>
          </>
        ) : (
          <Text as="p" variant="missing">
            {t("comparison.none")}
          </Text>
        )}
      </Stack>
    </Panel>
  );
};

const OutcomeFields = ({ form }: { form: DecisionFormModel }) => {
  const { t } = useTranslation(["committeeDecisions", "common"]);
  return (
    <Stack gap={4}>
      <div className={localStyles.outcomeFields}>
        <form.Field name="outcome">
          {(field) => (
            <FormSelect
              field={field}
              label={t("editor.outcome")}
              isRequired
              autoFocus
              items={decisionOutcomes.map((outcome) => ({
                id: outcome,
                label: t(decisionOutcomeKeys[outcome]),
              }))}
            />
          )}
        </form.Field>
        <form.Subscribe selector={(state) => state.values.outcome}>
          {(outcome) =>
            commitsFunding(outcome) && (
              <form.Field name="amount">
                {(field) => (
                  <FormMoneyField
                    field={field}
                    label={t("editor.amount")}
                    isRequired
                    prefix={{ text: "€", label: t("common:euros") }}
                    precisionMessage={t("validation.amountPrecision")}
                    description={
                      outcome === "Fund with conditions" ? t("editor.conditionalHint") : undefined
                    }
                  />
                )}
              </form.Field>
            )
          }
        </form.Subscribe>
      </div>
      <form.Subscribe selector={(state) => state.values.outcome}>
        {(outcome) =>
          outcome === "Fund with conditions" && (
            <form.Field name="conditions">
              {(field) => (
                <FormTextField
                  field={field}
                  label={t("editor.conditions")}
                  multiline
                  rows={3}
                  isRequired
                  maxLength={decisionLimits.conditionsLength}
                />
              )}
            </form.Field>
          )
        }
      </form.Subscribe>
    </Stack>
  );
};
