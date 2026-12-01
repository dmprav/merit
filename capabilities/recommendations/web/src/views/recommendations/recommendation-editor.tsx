import { useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import {
  Form,
  FormActions,
  RetainedDraftNotice,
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
  canChangeRecommendation,
} from "@merit/recommendations/domain";
import { Button } from "@merit/ui/button";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { DialogContent } from "@merit/ui/dialog";
import { useEditorFocusRestore } from "@merit/ui/editor-focus";
import { EditorLoading, EditorClose } from "@merit/ui/editor-loading";
import { Icon } from "@merit/ui/icon";
import { Stack } from "@merit/ui/layout";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";
import { useToastWhile } from "@merit/ui/toast";
import { Tooltip } from "@merit/ui/tooltip";

import type {
  RecommendationApplication,
  RecommendationRound,
  RecommendationDraft,
  SaveRecommendation,
} from "../../contracts/recommendations";
import type { RecommendationConflict } from "../../controllers/recommendations/use-recommendation";
import { useRecommendationEditor } from "../../controllers/recommendations/use-recommendation-editor";
import { recommendationFormSchema } from "./form-schema";
import { recommendationPositionKeys, recommendationSaveError } from "./messages";
import localStyles from "./recommendation-editor.module.css";
import { RecommendationSummary } from "./recommendation-summary";

const zeroAllocation = fromMinorUnits(0n);
const actionLabels = {
  recover: { tooltip: "editor.recover", accessible: "editor.recoverFor", text: "editor.recover" },
  resume: { tooltip: "editor.resume", accessible: "editor.resumeFor", text: "editor.resume" },
  defer: { tooltip: "intake.defer", accessible: "intake.deferFor", text: "intake.defer" },
  edit: { tooltip: "editor.edit", accessible: "editor.openFor", text: "editor.title" },
  add: { tooltip: "editor.add", accessible: "editor.addFor", text: "editor.add" },
} as const;

type ReadOnlyReason = "validation.roundEnded" | "editor.withdrawn";

const readOnlyReason = (
  application: RecommendationApplication,
  round: RecommendationRound,
): ReadOnlyReason | null => {
  if (round.endedAt) {
    return "validation.roundEnded";
  }
  return canChangeRecommendation(application) ? null : "editor.withdrawn";
};

type RecommendationEditorProps = {
  application: RecommendationApplication;
  round: RecommendationRound;
  disabled?: boolean;
  ready?: boolean;
  showActionLabel?: boolean;
  onClose?: () => void | Promise<void>;
  children?: (slots: {
    summary: ReactNode;
    editor: ReactNode;
    action: ReactNode;
    recoveryAction: ReactNode;
    closeAction: ReactNode;
  }) => ReactNode;
  draft?: RecommendationDraft;
  conflict?: RecommendationConflict | null;
  onDraftChange: (draft: RecommendationDraft | undefined, pristine?: boolean) => void;
  onSave: SaveRecommendation;
};

export const RecommendationEditor = (props: RecommendationEditorProps) => {
  const {
    application,
    round,
    disabled = false,
    ready = true,
    showActionLabel = false,
    draft,
    conflict = null,
    onDraftChange,
    onSave,
    onClose,
    children,
  } = props;
  const { t } = useTranslation("fundingRecommendations");
  const unavailable = readOnlyReason(application, round);
  const { editButton, markRestoreFocus } = useEditorFocusRestore();
  const editor = useRecommendationEditor({
    application,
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
    <RecommendationAction
      application={application}
      disabled={disabled || (!!unavailable && !editor.canResume)}
      recovering={!!unavailable && editor.canResume}
      showActionLabel={showActionLabel}
      canResume={editor.canResume}
      isOpen={editor.isOpen}
      ref={editButton}
      onOpen={editor.open}
    />
  );
  const summary = (
    <RecommendationSummaryContent
      recommendation={application.managerRecommendation}
      manager={round.manager}
    />
  );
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
      editor: renderRecommendationWriting({ ...writingProps, closeAction: null }),
    });
  }
  return (
    <RecommendationSection
      action={action}
      summary={summary}
      editor={renderRecommendationWriting({ ...writingProps, closeAction })}
    />
  );
};

const renderRecommendationWriting = ({
  isOpen,
  ...props
}: Omit<RecommendationFormProps, "initialDraft"> & {
  isOpen: boolean;
  unavailable: ReadOnlyReason | null;
  ready: boolean;
  draft?: RecommendationDraft;
  closeAction: ReactNode;
}): ReactNode => (isOpen ? <RecommendationWriting {...props} /> : null);

const RecommendationSummaryContent = ({
  recommendation,
  manager,
}: {
  recommendation: RecommendationApplication["managerRecommendation"];
  manager: RecommendationRound["manager"];
}) => {
  const { t } = useTranslation("fundingRecommendations");
  return recommendation ? (
    <RecommendationSummary recommendation={recommendation} manager={manager} />
  ) : (
    <Text as="p" variant="missing">
      {t("applications.notRecommended")}
    </Text>
  );
};

const RecommendationSection = ({
  action,
  summary,
  editor,
}: {
  action: ReactNode;
  summary: ReactNode;
  editor: ReactNode;
}) => {
  const { t } = useTranslation("fundingRecommendations");
  return (
    <>
      <div className={localStyles.header}>
        <SectionHeader title={t("applications.recommendation")} aside={action} />
      </div>
      {summary}
      {editor}
    </>
  );
};

const RecommendationWriting = ({
  ready,
  unavailable,
  draft,
  closeAction,
  ...props
}: Omit<RecommendationFormProps, "initialDraft"> & {
  ready: boolean;
  unavailable: ReadOnlyReason | null;
  draft?: RecommendationDraft;
  closeAction: ReactNode;
}) => {
  const { t } = useTranslation("fundingRecommendations");
  const [denied, setDenied] = useState<
    ReadOnlyReason | "editor.accessLost" | "editor.signedOut" | null
  >(null);
  if (!ready || !draft) {
    return (
      <DialogContent label={t("editor.openFor", { title: props.application.title })}>
        <EditorLoading />
        {closeAction}
      </DialogContent>
    );
  }
  const reason = unavailable ?? denied;
  if (reason) {
    const text = [
      [t("editor.position"), draft.position],
      [t("editor.amount"), draft.amount],
      [t("editor.reasoning"), draft.reasoning],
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

  const save: SaveRecommendation = async (value) => {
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

  return <RecommendationForm {...props} initialDraft={draft} onSave={save} />;
};

const recommendationActionLabels = (
  recovering: boolean,
  canResume: boolean,
  preparingDeferral: boolean,
  hasRecommendation: boolean,
) => {
  if (recovering) {
    return actionLabels.recover;
  }
  if (canResume) {
    return actionLabels.resume;
  }
  if (preparingDeferral) {
    return actionLabels.defer;
  }
  return hasRecommendation ? actionLabels.edit : actionLabels.add;
};

const RecommendationAction = ({
  application,
  disabled,
  showActionLabel,
  canResume,
  recovering,
  isOpen,
  ref,
  onOpen,
}: Pick<RecommendationEditorProps, "application" | "disabled" | "showActionLabel"> & {
  canResume: boolean;
  recovering: boolean;
  isOpen: boolean;
  ref: Ref<HTMLButtonElement>;
  onOpen: () => void;
}) => {
  const { t } = useTranslation("fundingRecommendations");
  const { title, managerRecommendation: recommendation } = application;
  const preparingDeferral = !recommendation && application.intakeStatus === "in_preparation";
  const labels = recommendationActionLabels(
    recovering,
    canResume,
    preparingDeferral,
    Boolean(recommendation),
  );
  const showLabel = preparingDeferral || showActionLabel;

  return (
    <span className={isOpen ? localStyles.editingAction : undefined}>
      <Tooltip content={t(labels.tooltip)}>
        <Button
          iconOnly={!showLabel}
          data-draft={canResume || undefined}
          ref={ref}
          variant={preparingDeferral ? "secondary" : "quiet"}
          isDisabled={disabled}
          aria-label={t(labels.accessible, { title })}
          onPress={onOpen}
        >
          {!preparingDeferral && <Icon name="edit" />}
          {showLabel && t(labels.text)}
        </Button>
      </Tooltip>
    </span>
  );
};

type RecommendationFormProps = {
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

const RecommendationForm = ({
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
