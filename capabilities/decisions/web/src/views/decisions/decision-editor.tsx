import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";

import { canChangeDecision, type DecisionVersion } from "@merit/decisions/domain";
import { useEditorWriting, type EditorDenial, type EditorWritingState } from "@merit/drafts";
import { DraftWriting } from "@merit/forms";
import type { Recommendation } from "@merit/recommendations/domain";
import { Button } from "@merit/ui/button";
import { useEditorFocusRestore } from "@merit/ui/editor-focus";
import { EditorClose } from "@merit/ui/editor-loading";
import { Icon } from "@merit/ui/icon";
import { SectionHeader } from "@merit/ui/section-header";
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
import { type DecisionFormProps, DecisionForm } from "./decision-form";
import { DecisionSummary } from "./decision-summary";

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
  /** How the composer presents the manager recommendation in the form's reference section. */
  renderRecommendation: (recommendation: Recommendation) => ReactNode;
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
    renderRecommendation,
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
  const { editButton, restoringFocus } = useEditorFocusRestore();
  const editor = useDecisionEditor({
    application,
    current: versions[0],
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

  const hasDecision = versions.length > 0;
  const action = (
    <DecisionAction
      application={application}
      hasDecision={hasDecision}
      disabled={disabled || (!!unavailable && !editor.canResume)}
      recovering={!!unavailable && editor.canResume}
      canResume={editor.canResume}
      isOpen={editor.isOpen}
      ref={editButton}
      onOpen={open}
    />
  );
  const summary = <DecisionSummary versions={versions} />;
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
    versions,
    renderRecommendation,
    onDraftChange,
    onSave: save,
    close,
  };
  const composed = slots({
    summary,
    action,
    closeAction,
    renderWriting: (closing) => <DecisionWriting {...writingProps} closeAction={closing} />,
  });
  if (children) {
    return children(composed);
  }
  return (
    <>
      <div className={localStyles.header}>
        <SectionHeader title={t("section.title")} aside={action} />
      </div>
      {composed.summary}
      <DecisionWriting {...writingProps} closeAction={closeAction} />
    </>
  );
};

const DecisionWriting = ({
  state,
  reason,
  draft,
  closeAction,
  ...props
}: Omit<DecisionFormProps, "initialDraft"> & {
  state: EditorWritingState;
  reason: EditorDenial | null;
  draft?: DecisionDraft;
  closeAction: ReactNode;
}) => {
  const { t } = useTranslation("committeeDecisions");
  return (
    <DraftWriting
      state={state}
      loadingLabel={t("section.recordFor", { title: props.application.title })}
      retained={{
        title: t("editor.retained"),
        message: reason ? t(reason) : "",
        fields: draft
          ? [
              [t("editor.outcome"), draft.outcome],
              [t("editor.amount"), draft.amount],
              [t("editor.conditions"), draft.conditions],
              [t("editor.reason"), draft.reason],
              [t("editor.decidedBy"), draft.decidedBy],
              [t("editor.decisionDate"), draft.decisionDate],
              [t("editor.changeExplanation"), draft.changeExplanation],
            ]
          : [],
        onDiscard: () => void props.close(true),
      }}
      closeAction={closeAction}
    >
      {draft && <DecisionForm {...props} initialDraft={draft} />}
    </DraftWriting>
  );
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
