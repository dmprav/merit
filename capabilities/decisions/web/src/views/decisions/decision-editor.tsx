import { useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { canChangeDecision, type DecisionVersion } from "@merit/decisions/domain";
import { RetainedDraftNotice } from "@merit/forms";
import type { Recommendation } from "@merit/recommendations/domain";
import { Button } from "@merit/ui/button";
import { DialogContent } from "@merit/ui/dialog";
import { useEditorFocusRestore } from "@merit/ui/editor-focus";
import { EditorClose, EditorLoading } from "@merit/ui/editor-loading";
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

type Denial = ReadOnlyReason | "editor.accessLost" | "editor.signedOut";

const readOnlyReason = (
  application: DecisionApplication,
  round: DecisionRound,
): ReadOnlyReason | null => {
  if (round.endedAt) {
    return "validation.roundEnded";
  }
  return canChangeDecision(application) ? null : "editor.withdrawn";
};

/** The save failures that deny saving for good, so the draft is kept to copy rather than edited. */
const denialFor = (failure: Awaited<ReturnType<SaveDecision>>): Denial | null => {
  switch (failure?.status) {
    case "signed_out":
      return "editor.signedOut";
    case "not_found":
      return "editor.accessLost";
    case "invalid":
      return failure.error === "round_ended"
        ? "validation.roundEnded"
        : failure.error === "application_withdrawn"
          ? "editor.withdrawn"
          : failure.error === "application_not_found"
            ? "editor.accessLost"
            : null;
    default:
      return null;
  }
};

/** A denial belongs to one opening, however the editor closes (another tab can clear the draft). */
const useDenial = (editor: { isOpen: boolean; save: SaveDecision }) => {
  const [denied, setDenied] = useState<Denial | null>(null);
  if (!editor.isOpen && denied) {
    setDenied(null);
  }

  const save: SaveDecision = async (value) => {
    const failure = await editor.save(value);
    setDenied((current) => denialFor(failure) ?? current);
    return failure;
  };

  return { denied, save };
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
  // The rest (record, round, draft, conflict, recommendation) passes through to the writing frame.
  const { disabled = false, ready = true, onSave, onClose, children, ...shared } = props;
  const { application, round, versions } = shared;
  const { t } = useTranslation("committeeDecisions");
  const unavailable = readOnlyReason(application, round);
  const { editButton, markRestoreFocus } = useEditorFocusRestore();
  const editor = useDecisionEditor({
    application,
    current: versions[0],
    ready,
    draft: shared.draft,
    onDraftChange: shared.onDraftChange,
    onSave,
    onClose: async () => {
      markRestoreFocus();
      await onClose?.();
    },
  });

  const { denied, save: saveUnlessDenied } = useDenial(editor);
  const reason = unavailable ?? denied;
  const loading = !ready || !editor.draft;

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
      onOpen={editor.open}
    />
  );
  // The open form shows the saved decision in its own section; nothing else does.
  const summary =
    editor.isOpen && !loading && !reason ? null : <DecisionSummary versions={versions} />;
  const closeAction = (
    <EditorClose
      label={t("editor.close")}
      onClose={() => void editor.close()}
      autoFocus={loading}
      isDisabled={editor.isSaving}
      iconOnly
    />
  );
  const writingProps = {
    ...shared,
    isOpen: editor.isOpen,
    reason,
    ready,
    draft: editor.draft,
    onSave: saveUnlessDenied,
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
  reason: Denial | null;
  ready: boolean;
  draft?: DecisionDraft;
  closeAction: ReactNode;
}): ReactNode => (isOpen ? <DecisionWriting {...props} /> : null);

const DecisionWriting = ({
  ready,
  reason,
  draft,
  closeAction,
  ...props
}: Omit<DecisionFormProps, "initialDraft"> & {
  ready: boolean;
  reason: Denial | null;
  draft?: DecisionDraft;
  closeAction: ReactNode;
}) => {
  const { t } = useTranslation("committeeDecisions");
  if (!ready || !draft) {
    return (
      <DialogContent label={t("section.recordFor", { title: props.application.title })}>
        <EditorLoading />
        {closeAction}
      </DialogContent>
    );
  }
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
  return <DecisionForm {...props} initialDraft={draft} />;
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
