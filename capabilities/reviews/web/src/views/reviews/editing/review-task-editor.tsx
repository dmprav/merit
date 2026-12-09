import { useTranslation } from "react-i18next";

import { RetainedDraftNotice } from "@merit/forms";
import { Button } from "@merit/ui/button";
import { DialogContent } from "@merit/ui/dialog";
import { EditorLoading } from "@merit/ui/editor-loading";
import { Icon } from "@merit/ui/icon";
import { useToastWhile } from "@merit/ui/toast";

import type { ReviewProps, ReviewData } from "../../../contracts/reviews";
import { type useManagerReviewers } from "../../../controllers/reviewer/use-manager-reviewers";
import type { ReviewFormValues } from "../../../controllers/reviews/drafts";
import { type useReview } from "../../../controllers/reviews/use-review";
import { ManagerReviewers } from "../../reviewer/manager-reviewers";
import { ReviewForm } from "./review-form";
import { recordingBlockedContactIds } from "./review-work-actions";

export const ReviewTaskClose = ({
  work,
  managing,
  disabled,
  onClose,
}: {
  work: ReturnType<typeof useReview>;
  managing: boolean;
  disabled: boolean;
  onClose: () => void;
}) => {
  const { t } = useTranslation("reviews");
  return (
    <Button
      variant="quiet"
      iconOnly
      autoFocus={managing || !work.ready}
      aria-label={t("closeTask")}
      isDisabled={disabled || work.saving}
      onPress={onClose}
    >
      <Icon name="close" />
    </Button>
  );
};

export const ReviewTaskEditor = ({
  work,
  application,
  round,
  data,
  managing,
  readOnly,
  participation,
}: {
  work: ReturnType<typeof useReview>;
  application: ReviewProps["application"];
  round: ReviewProps["round"];
  data: ReviewData;
  managing: boolean;
  readOnly: boolean;
  participation: ReturnType<typeof useManagerReviewers>;
}) => (
  <>
    {!readOnly && work.editing && (
      <ReviewEditor
        work={work}
        application={application}
        round={round}
        data={data}
        disabledContactIds={[
          ...work.reviewerAuthoredContactIds,
          ...recordingBlockedContactIds(work.pending, participation),
        ]}
      />
    )}
    {managing && participation && (
      <ManagerReviewers reviews={work.state} work={participation} readOnly={readOnly} />
    )}
  </>
);

const ReviewEditor = ({
  work,
  application,
  round,
  data,
  disabledContactIds,
}: {
  work: ReturnType<typeof useReview>;
  application: ReviewProps["application"];
  round: ReviewProps["round"];
  data: ReviewData;
  disabledContactIds: readonly string[];
}) => {
  const { t } = useTranslation("reviews");
  const {
    draft,
    close,
    conflict,
    missingTarget,
    discard,
    state,
    versions,
    updateValues,
    saveDraft,
  } = work;
  const targetChanged = conflict && !missingTarget && !work.awaitingCurrent;
  const refusedSaveWarning = targetChanged
    ? "assessmentNotSavedReviewChanged"
    : "assessmentNotSaved";
  const warning = t(work.refusedSave ? refusedSaveWarning : "conflict");
  useToastWhile(
    work.refusedSave > 0 || targetChanged ? { tone: "warning", message: warning } : null,
    `${work.conflictIdentity}:${work.refusedSave}:${warning}`,
  );
  if (!work.ready || !draft) {
    return (
      <DialogContent label={t(work.mode ?? "record")}>
        <EditorLoading />
      </DialogContent>
    );
  }
  if (missingTarget) {
    return (
      <DialogContent label={t("retainedTitle")}>
        <RetainedReview work={work} autoFocus />
      </DialogContent>
    );
  }
  return (
    <ReviewForm
      key={draft.id}
      draft={draft}
      followUp={state.assessments.some((item) => item.contactId === draft.values.contactId)}
      workspaceSlug={data.workspaceSlug}
      disabledContactIds={disabledContactIds}
      versions={[...versions]
        .sort((a, b) => b - a)
        .map((version) => ({
          id: String(version),
          label: t(version === application.version ? "currentVersion" : "version", { version }),
        }))}
      criteriaHistory={round.criteriaHistory}
      isConflict={conflict}
      isSaveDisabled={work.awaitingCurrent || work.refreshing}
      onRetryRead={work.awaitingCurrent && work.refreshError === "read" ? work.refresh : undefined}
      onChange={updateValues}
      onDiscard={discard}
      onClose={close}
      onSave={saveDraft}
    />
  );
};

export const RetainedReview = ({
  work,
  ended = false,
  autoFocus,
  onDiscard,
}: {
  work: ReturnType<typeof useReview>;
  ended?: boolean;
  autoFocus?: boolean;
  onDiscard?: () => void;
}) => {
  const { t } = useTranslation("reviews");
  const { draft } = work;
  if (!work.ready || !draft) {
    return null;
  }
  const reviewer = work.state.assessments.find((item) => item.id === draft.id)?.reviewer;
  const text = retainedReviewText(draft.values, reviewer);
  return (
    <RetainedDraftNotice
      autoFocus={autoFocus}
      title={t(ended ? "unsavedAssessment" : "retainedTitle")}
      message={t(ended ? "roundEndedDraft" : "assessmentUnavailable")}
      textToCopy={text}
      isDisabled={work.saving}
      onDiscard={onDiscard ?? work.discard}
    >
      {text
        .split("\n\n")
        .filter(Boolean)
        .map((block, index) => (
          <p key={index}>{block}</p>
        ))}
    </RetainedDraftNotice>
  );
};

const retainedReviewText = (values: ReviewFormValues, reviewer?: string) =>
  [
    reviewer,
    values.date,
    values.position,
    values.amount,
    values.applicationVersion !== null ? `Application v${values.applicationVersion}` : null,
    values.criteriaVersion !== null ? `Criteria v${values.criteriaVersion}` : null,
    values.reasoning,
    ...values.observations
      .filter((item) => item.text.trim())
      .map((item) => `${item.criterion}\n${item.text}`),
    values.note,
  ]
    .filter((part): part is string => Boolean(part?.trim()))
    .join("\n\n");
