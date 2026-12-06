import { useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { canChangeDecision, type DecisionVersion } from "@merit/decisions/domain";
import { RetainedDraftNotice } from "@merit/forms";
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
  /** The manager recommendation as the composer presents it; shown while a decision is edited. */
  recommendation?: ReactNode;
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
    recommendation,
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
    recommendation,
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
      {/* The open form shows the saved decision in its own section. */}
      {editor.isOpen && ready && editor.draft && !unavailable ? null : summary}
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
