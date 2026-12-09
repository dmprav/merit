import type { ReactNode } from "react";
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
import { Stack } from "@merit/ui/layout";
import { Section, Sections } from "@merit/ui/sections";
import { Text } from "@merit/ui/text";
import { useToastWhile } from "@merit/ui/toast";

import type {
  DecisionApplication,
  DecisionRound,
  DecisionDraft,
  ManagerRecommendation,
  SaveDecision,
} from "../../contracts/decisions";
import type { DecisionConflict } from "../../controllers/decisions/use-decision";
import { DecisionBudget } from "./decision-budget";
import localStyles from "./decision-editor.module.css";
import { DecisionSummary } from "./decision-summary";
import { decisionFormSchema } from "./form-schema";
import { decisionError, decisionOutcomeKeys, decisionSaveError } from "./messages";

export type DecisionFormProps<Recommendation extends ManagerRecommendation> = {
  application: DecisionApplication<Recommendation>;
  round: DecisionRound;
  versions: readonly DecisionVersion[];
  initialDraft: DecisionDraft;
  /** How the manager recommendation is presented; the caller owns it. */
  renderRecommendation: (recommendation: Recommendation) => ReactNode;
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

export const DecisionForm = <Recommendation extends ManagerRecommendation>({
  application,
  round,
  versions,
  initialDraft,
  renderRecommendation,
  conflict = null,
  onDraftChange,
  onSave,
  close,
}: DecisionFormProps<Recommendation>) => {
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
      <Sections>
        <ReferenceSections
          recommendation={application.managerRecommendation}
          renderRecommendation={renderRecommendation}
          versions={versions}
        />
        <Section title={t("editor.decisionSection")}>
          <Stack gap={5}>
            {application.intakeStatus === "in_preparation" && (
              <p>{t("validation.applicationNotReady")}</p>
            )}
            <OutcomeFields form={form} />
            <JustificationFields form={form} amending={amending} />
            <Text as="p" variant="caption">
              {t("editor.recordedByNote")}
            </Text>
          </Stack>
        </Section>
        <Section title={t("editor.budgetImpact")}>
          <DecisionBudget
            form={form}
            round={round}
            versions={versions}
            // The save error already says the round has no budget; say it once.
            isBudgetErrorShown={submission.error === decisionError(t, "budget_required")}
          />
        </Section>
      </Sections>
    </Form>
  );
};

/** The records the decision answers to: the manager recommendation, and the decision being amended. */
const ReferenceSections = <Recommendation extends ManagerRecommendation>({
  recommendation,
  renderRecommendation,
  versions,
}: {
  recommendation: Recommendation | null;
  renderRecommendation: (recommendation: Recommendation) => ReactNode;
  versions: readonly DecisionVersion[];
}) => {
  const { t } = useTranslation("committeeDecisions");
  return (
    <>
      <Section title={t("comparison.title")}>
        {recommendation ? (
          renderRecommendation(recommendation)
        ) : (
          <Text as="p" variant="missing">
            {t("comparison.none")}
          </Text>
        )}
      </Section>
      {versions.length > 0 && (
        <Section title={t("editor.currentDecision")}>
          <DecisionSummary versions={versions} />
        </Section>
      )}
    </>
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
