import { useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import {
  canChangeDecision,
  commitsFunding,
  decisionLimits,
  decisionOutcomes,
  previewCommitment,
  type DecisionContent,
  type DecisionOutcome,
  type DecisionVersion,
} from "@merit/decisions/domain";
import {
  Form,
  FormActions,
  RetainedDraftNotice,
  FormDateField,
  FormMoneyField,
  FormSelect,
  FormTextField,
  useForm,
  useTranslatedSchema,
} from "@merit/forms";
import { useFormat } from "@merit/i18n/format";
import { fromMinorUnits, type Money } from "@merit/money";
import { parseMoneyInput } from "@merit/money/input";
import { Button } from "@merit/ui/button";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { DialogContent } from "@merit/ui/dialog";
import { useEditorFocusRestore } from "@merit/ui/editor-focus";
import { EditorClose, EditorLoading } from "@merit/ui/editor-loading";
import { Icon } from "@merit/ui/icon";
import { Reading, Stack } from "@merit/ui/layout";
import { Link } from "@merit/ui/link";
import { Panel } from "@merit/ui/panel";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";
import { useToastWhile } from "@merit/ui/toast";
import { Tooltip } from "@merit/ui/tooltip";

import type {
  DecisionApplication,
  DecisionRound,
  DecisionDraft,
  SaveDecision,
} from "../../contracts/decisions";
import type { DecisionConflict } from "../../controllers/decisions/use-decision";
import { useDecisionEditor } from "../../controllers/decisions/use-decision-editor";
import localStyles from "./decision-editor.module.css";
import { DecisionSummary } from "./decision-summary";
import { decisionFormSchema } from "./form-schema";
import {
  decisionError,
  decisionOutcomeKeys,
  decisionSaveError,
  recommendationPositionKeys,
} from "./messages";

const zero = fromMinorUnits(0n);

type ReadOnlyReason = "validation.roundEnded" | "editor.withdrawn";

const readOnlyReason = (
  application: DecisionApplication,
  round: DecisionRound,
): ReadOnlyReason | null => {
  if (round.endedAt) {
    return "validation.roundEnded";
  }
  return canChangeDecision(application) ? null : "editor.withdrawn";
};

type DecisionEditorProps = {
  application: DecisionApplication;
  round: DecisionRound;
  versions: readonly DecisionVersion[];
  disabled?: boolean;
  ready?: boolean;
  onClose?: () => void | Promise<void>;
  children?: (slots: {
    summary: ReactNode;
    editor: ReactNode;
    action: ReactNode;
    recoveryAction: ReactNode;
    closeAction: ReactNode;
  }) => ReactNode;
  draft?: DecisionDraft;
  conflict?: DecisionConflict | null;
  onDraftChange: (draft: DecisionDraft | undefined, pristine?: boolean) => void;
  onSave: SaveDecision;
};

export const DecisionEditor = (props: DecisionEditorProps) => {
  const {
    application,
    round,
    versions,
    disabled = false,
    ready = true,
    draft,
    conflict = null,
    onDraftChange,
    onSave,
    onClose,
    children,
  } = props;
  const { t } = useTranslation("committeeDecisions");
  const unavailable = readOnlyReason(application, round);
  const { editButton, markRestoreFocus } = useEditorFocusRestore();
  const editor = useDecisionEditor({
    application,
    current: versions[0],
    ready,
    draft,
    onDraftChange,
    onSave,
    onClose: async () => {
      markRestoreFocus();
      await onClose?.();
    },
  });

  const action = (
    <DecisionAction
      application={application}
      hasDecision={versions.length > 0}
      disabled={disabled || (!!unavailable && !editor.canResume)}
      recovering={!!unavailable && editor.canResume}
      canResume={editor.canResume}
      isOpen={editor.isOpen}
      ref={editButton}
      onOpen={editor.open}
    />
  );
  const summary = <DecisionSummary versions={versions} />;
  const closeAction = (
    <EditorClose
      label={t("editor.close")}
      onClose={() => void editor.close()}
      autoFocus={!ready || !editor.draft}
      isDisabled={editor.isSaving}
      iconOnly
    />
  );
  const writingProps = {
    isOpen: editor.isOpen,
    unavailable,
    ready,
    draft: editor.draft,
    conflict,
    application,
    round,
    versions,
    onDraftChange,
    onSave: editor.save,
    close: editor.close,
  };

  if (children) {
    return children({
      summary,
      action,
      closeAction,
      recoveryAction: !!unavailable && editor.canResume ? action : null,
      editor: renderDecisionWriting({ ...writingProps, closeAction: null }),
    });
  }
  return (
    <>
      <div className={localStyles.header}>
        <SectionHeader title={t("section.title")} aside={action} />
      </div>
      {summary}
      {renderDecisionWriting({ ...writingProps, closeAction })}
    </>
  );
};

const renderDecisionWriting = ({
  isOpen,
  ...props
}: Omit<DecisionFormProps, "initialDraft"> & {
  isOpen: boolean;
  unavailable: ReadOnlyReason | null;
  ready: boolean;
  draft?: DecisionDraft;
  closeAction: ReactNode;
}): ReactNode => (isOpen ? <DecisionWriting {...props} /> : null);

const DecisionWriting = ({
  ready,
  unavailable,
  draft,
  closeAction,
  ...props
}: Omit<DecisionFormProps, "initialDraft"> & {
  ready: boolean;
  unavailable: ReadOnlyReason | null;
  draft?: DecisionDraft;
  closeAction: ReactNode;
}) => {
  const { t } = useTranslation("committeeDecisions");
  const [denied, setDenied] = useState<
    ReadOnlyReason | "editor.accessLost" | "editor.signedOut" | null
  >(null);
  if (!ready || !draft) {
    return (
      <DialogContent label={t("section.recordFor", { title: props.application.title })}>
        <EditorLoading />
        {closeAction}
      </DialogContent>
    );
  }
  const reason = unavailable ?? denied;
  if (reason) {
    const text = [
      [t("editor.outcome"), draft.outcome],
      [t("editor.amount"), draft.amount],
      [t("editor.conditions"), draft.conditions],
      [t("editor.reason"), draft.reason],
      [t("editor.decidedBy"), draft.decidedBy],
      [t("editor.decisionDate"), draft.decisionDate],
      [t("editor.changeExplanation"), draft.changeExplanation],
    ]
      .map(([label, value]) => label + "\n" + value)
      .join("\n\n");
    return (
      <DialogContent role="group" label={t("editor.retained")}>
        <RetainedDraftNotice
          autoFocus
          title={t("editor.retained")}
          message={t(reason)}
          textToCopy={text}
          onDiscard={() => void props.close(true)}
        />
        {closeAction}
      </DialogContent>
    );
  }

  const save: SaveDecision = async (value) => {
    const failure = await props.onSave(value);
    if (failure?.status === "invalid" && failure.error === "round_ended") {
      setDenied("validation.roundEnded");
    } else if (failure?.status === "invalid" && failure.error === "application_withdrawn") {
      setDenied("editor.withdrawn");
    } else if (
      failure?.status === "not_found" ||
      (failure?.status === "invalid" && failure.error === "application_not_found")
    ) {
      setDenied("editor.accessLost");
    } else if (failure?.status === "signed_out") {
      setDenied("editor.signedOut");
    }
    return failure;
  };

  return <DecisionForm {...props} initialDraft={draft} onSave={save} />;
};

const DecisionAction = ({
  application,
  hasDecision,
  disabled,
  canResume,
  recovering,
  isOpen,
  ref,
  onOpen,
}: {
  application: DecisionApplication;
  hasDecision: boolean;
  disabled: boolean;
  canResume: boolean;
  recovering: boolean;
  isOpen: boolean;
  ref: Ref<HTMLButtonElement>;
  onOpen: () => void;
}) => {
  const { t } = useTranslation("committeeDecisions");
  const { title } = application;
  const labels = recovering
    ? ({ text: "editor.recover", accessible: "editor.recoverFor" } as const)
    : canResume
      ? ({ text: "section.resume", accessible: "section.resumeFor" } as const)
      : hasDecision
        ? ({ text: "section.change", accessible: "section.changeFor" } as const)
        : ({ text: "section.record", accessible: "section.recordFor" } as const);

  return (
    <span className={isOpen ? localStyles.editingAction : undefined}>
      <Tooltip content={t(labels.text)}>
        <Button
          iconOnly
          data-draft={canResume || undefined}
          ref={ref}
          variant="quiet"
          isDisabled={disabled}
          aria-label={t(labels.accessible, { title })}
          onPress={onOpen}
        >
          <Icon name="edit" />
        </Button>
      </Tooltip>
    </span>
  );
};

type DecisionFormProps = {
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

const DecisionForm = ({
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

/** The committed and available figures a draft would leave, or the excess it would cause. */
const budgetPreview = (
  round: { budget: Money | null; committed: Money },
  current: DecisionContent | null,
  outcome: DecisionOutcome,
  amount: string,
) => {
  const next = commitsFunding(outcome) ? parseMoneyInput(amount) : zero;
  if (next === null) {
    return { committed: null, available: null, excess: null, noBudget: false };
  }
  const preview = previewCommitment(round, current, { outcome, amount: next });
  if (preview.ok) {
    return { ...preview.totals, excess: null, noBudget: false };
  }
  const committed = "committed" in preview ? preview.committed : null;
  const excess =
    preview.error === "commitment_exceeds_budget" && "excess" in preview ? preview.excess : null;
  return { committed, available: null, excess, noBudget: preview.error === "budget_required" };
};

const DecisionBudget = ({
  form,
  round,
  versions,
  isBudgetErrorShown,
}: Pick<DecisionFormProps, "round" | "versions"> & {
  form: DecisionFormModel;
  isBudgetErrorShown: boolean;
}) => {
  const { t } = useTranslation(["committeeDecisions", "common"]);
  const { money } = useFormat();
  const current = versions[0]?.decision ?? null;
  return (
    <div className={localStyles.budgetContext}>
      <Stack gap={2}>
        <BudgetFigure label={t("budget.committedBefore")} amount={money(round.totals.committed)} />
        <BudgetFigure
          label={t("budget.availableBefore")}
          amount={round.totals.available === null ? "—" : money(round.totals.available)}
        />
        {round.totals.withdrawnApplications > 0 && (
          <Text as="p" variant="caption">
            {t("budget.withdrawnNotCounted", { count: round.totals.withdrawnApplications })}
          </Text>
        )}
        <form.Subscribe selector={(state) => [state.values.outcome, state.values.amount] as const}>
          {([outcome, amount]) => {
            const { committed, available, excess, noBudget } = budgetPreview(
              { budget: round.budget, committed: round.totals.committed },
              current,
              outcome,
              amount,
            );

            return (
              <div role="status" aria-label={t("budget.preview")}>
                <Stack gap={2}>
                  <BudgetFigure
                    label={t("budget.committedAfter")}
                    amount={committed === null ? "—" : money(committed)}
                  />
                  {excess ? (
                    <BudgetFigure label={t("budget.over")} amount={money(excess)} isOver />
                  ) : (
                    <BudgetFigure
                      label={t("budget.availableAfter")}
                      amount={available === null ? "—" : money(available)}
                    />
                  )}
                  {noBudget && !isBudgetErrorShown && (
                    <Text as="p" variant="attention">
                      {t("budget.noBudget")}
                    </Text>
                  )}
                </Stack>
              </div>
            );
          }}
        </form.Subscribe>
        <Text as="p" variant="caption">
          <Link href="/docs/decisions#budget" target="_blank" rel="noopener noreferrer">
            {t("budget.guide")}
          </Link>
        </Text>
      </Stack>
    </div>
  );
};
