import { useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { RetainedDraftNotice } from "@merit/forms";
import { canChangeRecommendation, type Recommendation } from "@merit/recommendations/domain";
import { Button } from "@merit/ui/button";
import { DialogContent } from "@merit/ui/dialog";
import { useEditorFocusRestore } from "@merit/ui/editor-focus";
import { EditorClose, EditorLoading } from "@merit/ui/editor-loading";
import { Icon } from "@merit/ui/icon";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";
import { Tooltip } from "@merit/ui/tooltip";

import type {
  RecommendationApplication,
  RecommendationRound,
  RecommendationDraft,
  RecommendationFailure,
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

type Denial = ReadOnlyReason | "editor.accessLost" | "editor.signedOut";

const readOnlyReason = (
  application: RecommendationApplication,
  round: RecommendationRound,
): ReadOnlyReason | null => {
  if (round.endedAt) {
    return "validation.roundEnded";
  }
  return canChangeRecommendation(application) ? null : "editor.withdrawn";
};

const denials: Record<string, Denial> = {
  round_ended: "validation.roundEnded",
  application_withdrawn: "editor.withdrawn",
  application_not_found: "editor.accessLost",
};

/**
 * Tracks the save failures that deny saving for good, so the draft is kept to copy rather than
 * edited. A denial belongs to one opening, however the editor closes (another tab can clear the
 * draft), so it ends with the opening.
 */
const useDenial = (editor: {
  isOpen: boolean;
  save: (value: Recommendation) => Promise<RecommendationFailure | null>;
}) => {
  const [denied, setDenied] = useState<Denial | null>(null);
  if (!editor.isOpen && denied) {
    setDenied(null);
  }

  const save: SaveRecommendation = async (value) => {
    const failure = await editor.save(value);
    const found =
      failure?.status === "signed_out"
        ? "editor.signedOut"
        : failure?.status === "not_found"
          ? "editor.accessLost"
          : failure?.status === "invalid"
            ? denials[failure.error]
            : undefined;
    if (found) {
      setDenied(found);
    }
    return failure;
  };

  return { denied, save };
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

  const { denied, save } = useDenial(editor);
  const reason = unavailable ?? denied;
  const loading = !ready || !editor.draft;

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
  // The open form lists the saved recommendation in its own section; nothing else does.
  const summary =
    editor.isOpen && !loading && !reason ? null : (
      <RecommendationSummaryContent
        recommendation={application.managerRecommendation}
        manager={round.manager}
        applicationVersion={application.version}
      />
    );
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
    isOpen: editor.isOpen,
    reason,
    ready,
    draft: editor.draft,
    conflict,
    application,
    round,
    onDraftChange,
    onSave: save,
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
  reason: Denial | null;
  ready: boolean;
  draft?: RecommendationDraft;
  closeAction: ReactNode;
}): ReactNode => (isOpen ? <RecommendationWriting {...props} /> : null);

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
  ready,
  reason,
  draft,
  closeAction,
  ...props
}: Omit<RecommendationFormProps, "initialDraft"> & {
  ready: boolean;
  reason: Denial | null;
  draft?: RecommendationDraft;
  closeAction: ReactNode;
}) => {
  const { t } = useTranslation("fundingRecommendations");
  if (ready && draft && reason) {
    const fields = [
      [t("editor.position"), draft.position],
      [t("editor.amount"), draft.amount],
      [t("editor.reasoning"), draft.reasoning],
    ];
    return (
      <DialogContent role="group" label={t("editor.retained")}>
        <RetainedDraftNotice
          autoFocus
          title={t("editor.retained")}
          message={t(reason)}
          textToCopy={fields.map(([label, value]) => `${label}\n${value}`).join("\n\n")}
          onDiscard={() => void props.close(true)}
        />
        {closeAction}
      </DialogContent>
    );
  }
  return ready && draft ? (
    <RecommendationForm {...props} initialDraft={draft} />
  ) : (
    <DialogContent label={t("editor.openFor", { title: props.application.title })}>
      <EditorLoading />
      {closeAction}
    </DialogContent>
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
