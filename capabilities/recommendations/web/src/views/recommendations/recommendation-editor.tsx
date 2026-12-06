import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";

import { useEditorWriting, type EditorDenial, type EditorWritingState } from "@merit/drafts";
import { DraftWriting } from "@merit/forms";
import { canChangeRecommendation } from "@merit/recommendations/domain";
import { Button } from "@merit/ui/button";
import { useEditorFocusRestore } from "@merit/ui/editor-focus";
import { EditorClose } from "@merit/ui/editor-loading";
import { Icon } from "@merit/ui/icon";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";
import { Tooltip } from "@merit/ui/tooltip";

import type {
  RecommendationApplication,
  RecommendationRound,
  RecommendationDraft,
  SaveRecommendation,
} from "../../contracts/recommendations";
import type { RecommendationConflict } from "../../controllers/recommendations/use-recommendation";
import { useRecommendationEditor } from "../../controllers/recommendations/use-recommendation-editor";
import localStyles from "./recommendation-editor.module.css";
import { type RecommendationFormProps, RecommendationForm } from "./recommendation-form";
import { RecommendationJudgment } from "./recommendation-judgment";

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
  const { editButton, restoringFocus } = useEditorFocusRestore();
  const editor = useRecommendationEditor({
    application,
    ready,
    draft,
    onDraftChange,
    onSave,
    onClose: restoringFocus(onClose),
  });

  const { state, reason, closeState, slots, open, close, save } = useEditorWriting(editor, {
    ready,
    unavailable,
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
      onOpen={open}
    />
  );
  const summary = (
    <RecommendationSummaryContent
      recommendation={application.managerRecommendation}
      manager={round.manager}
      applicationVersion={application.version}
    />
  );
  const closeAction = (
    <EditorClose label={t("editor.close")} onClose={() => void close()} {...closeState} iconOnly />
  );
  const writingProps = {
    state,
    reason,
    draft: editor.draft,
    conflict,
    application,
    round,
    onDraftChange,
    onSave: save,
    close,
  };
  const composed = slots({
    summary,
    action,
    closeAction,
    renderWriting: (closing) => <RecommendationWriting {...writingProps} closeAction={closing} />,
  });
  if (children) {
    return children(composed);
  }
  return (
    <RecommendationSection
      action={action}
      summary={composed.summary}
      editor={<RecommendationWriting {...writingProps} closeAction={closeAction} />}
    />
  );
};

const RecommendationSummaryContent = ({
  recommendation,
  manager,
  applicationVersion,
}: {
  recommendation: RecommendationApplication["managerRecommendation"];
  manager: RecommendationRound["manager"];
  applicationVersion: RecommendationApplication["version"];
}) => {
  const { t } = useTranslation("fundingRecommendations");
  return recommendation ? (
    <RecommendationJudgment
      recommendation={recommendation}
      manager={manager}
      applicationVersion={applicationVersion}
    />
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
  state,
  reason,
  draft,
  closeAction,
  ...props
}: Omit<RecommendationFormProps, "initialDraft"> & {
  state: EditorWritingState;
  reason: EditorDenial | null;
  draft?: RecommendationDraft;
  closeAction: ReactNode;
}) => {
  const { t } = useTranslation("fundingRecommendations");
  return (
    <DraftWriting
      state={state}
      loadingLabel={t("editor.openFor", { title: props.application.title })}
      retained={{
        title: t("editor.retained"),
        message: reason ? t(reason) : "",
        fields: draft
          ? [
              [t("editor.position"), draft.position],
              [t("editor.amount"), draft.amount],
              [t("editor.reasoning"), draft.reasoning],
            ]
          : [],
        onDiscard: () => void props.close(true),
      }}
      closeAction={closeAction}
    >
      {draft && <RecommendationForm {...props} initialDraft={draft} />}
    </DraftWriting>
  );
};

const recommendationActionLabels = ({
  recovering,
  canResume,
  preparingDeferral,
  hasRecommendation,
}: {
  recovering: boolean;
  canResume: boolean;
  preparingDeferral: boolean;
  hasRecommendation: boolean;
}) => {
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
  const labels = recommendationActionLabels({
    recovering,
    canResume,
    preparingDeferral,
    hasRecommendation: Boolean(recommendation),
  });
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
