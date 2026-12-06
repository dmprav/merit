import { useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { RetainedDraftNotice } from "@merit/forms";
import { canChangeRecommendation } from "@merit/recommendations/domain";
import { Button } from "@merit/ui/button";
import { DialogContent } from "@merit/ui/dialog";
import { useEditorFocusRestore } from "@merit/ui/editor-focus";
import { EditorLoading, EditorClose } from "@merit/ui/editor-loading";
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
      applicationVersion={application.version}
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
      // The open form lists the saved recommendation in its own section.
      summary={editor.isOpen && ready && editor.draft && !unavailable ? null : summary}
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
