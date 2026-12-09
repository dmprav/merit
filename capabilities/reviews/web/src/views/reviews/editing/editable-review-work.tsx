import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Divider } from "@merit/ui/divider";
import { Notice } from "@merit/ui/notice";
import { ReferencePane, ReferenceWorkspace, WorkPane } from "@merit/ui/reference-workspace";
import { useEventToast, useToastWhile } from "@merit/ui/toast";

import type { ReviewData } from "../../../contracts/reviews";
import { useManagerReviewers } from "../../../controllers/reviewer/use-manager-reviewers";
import { useReview } from "../../../controllers/reviews/use-review";
import { reviewError } from "../messages";
import { ReviewContent } from "../reading/review-content";
import type { ReviewReading } from "../reading/use-review-reading";
import type { ReviewWorkProps, ReviewWorkspace } from "../review-work";
import styles from "../review-work.module.css";
import { ReviewTaskClose, ReviewTaskEditor, RetainedReview } from "./review-task-editor";
import { ReviewToolbar, useReviewItemActions } from "./review-work-actions";

export const EditableReviewWork = ({
  application,
  round,
  availableApplicationVersions,
  reading,
  children,
  disabled = false,
  readOnly = false,
  onInspectVersion,
  data,
}: ReviewWorkProps & { data: ReviewData; reading: ReviewReading }) => {
  const { t } = useTranslation("reviews");
  const work = useReview({ application, round, availableApplicationVersions, data });
  const editing = !readOnly && work.editing;
  const { managing, actionRef, start, resume, startManaging, close } = useReviewTask(
    work,
    editing,
    Boolean(data.participation),
    reading.heading,
  );
  const participation = useManagerReviewers(data.participation, work.state.revision);
  const taskDisabled = disabled || managing;

  const actions = (
    <ReviewToolbar
      work={work}
      onStart={start}
      onResume={resume}
      actionRef={actionRef}
      disabled={taskDisabled}
      workspaceSlug={data.workspaceSlug}
      onManage={startManaging}
      readOnly={readOnly}
    />
  );
  const editorTitle = t(reviewTaskTitle(work.mode, managing, readOnly));
  const active = editing || managing;
  const editorCloseAction = (
    <ReviewTaskClose work={work} managing={managing} disabled={disabled} onClose={close} />
  );
  const editor = (
    <ReviewTaskEditor
      work={work}
      application={application}
      round={round}
      data={data}
      managing={managing}
      readOnly={readOnly}
      participation={participation}
    />
  );
  const headerActions = !children && actions;

  const itemActions = useReviewItemActions({
    work,
    participation,
    start,
    disabled: taskDisabled,
    workspaceSlug: data.workspaceSlug,
    readOnly,
    reviewHeading: reading.heading,
  });

  const content = (inspectVersion = onInspectVersion) => (
    <ReviewContent
      reading={reading}
      onInspectVersion={inspectVersion}
      application={application}
      round={round}
      headerActions={headerActions}
      {...itemActions}
    />
  );

  const feedback: ReviewWorkspace["feedback"] = (focusReading) =>
    readOnly ? (
      <RetainedReview
        work={work}
        ended
        onDiscard={() => {
          work.discard();
          if (focusReading) {
            focusReading();
          } else {
            reading.heading.current?.focus();
          }
        }}
      />
    ) : (
      <ReviewFeedback work={work} />
    );

  const slots = {
    content,
    reading,
    editor,
    feedback,
    active,
    fill: editing,
    editorTitle,
    editorCloseAction,
    actions,
  };
  return children ? children(slots) : <ReviewWorkspaceFrame {...slots} />;
};

const ReviewWorkspaceFrame = ({
  content,
  editor,
  feedback,
  active,
  fill,
  editorTitle,
  editorCloseAction,
}: ReviewWorkspace) => {
  const { t } = useTranslation("reviews");
  return (
    <ReferenceWorkspace after={feedback?.()}>
      <ReferencePane label={t("reference")}>{content()}</ReferencePane>
      <WorkPane
        label={t("reviewTask")}
        title={active && editorTitle}
        titleActions={editorCloseAction}
        fill={fill}
      >
        {editor}
      </WorkPane>
    </ReferenceWorkspace>
  );
};

const reviewTaskTitle = (
  mode: ReturnType<typeof useReview>["mode"],
  managing: boolean,
  readOnly: boolean,
) => {
  if (readOnly) {
    return "reviewerAssignments";
  }
  return managing ? "manageReviews" : (mode ?? "record");
};

const useReviewTask = (
  work: ReturnType<typeof useReview>,
  editing: boolean,
  canManage: boolean,
  readingHeading: ReviewReading["heading"],
) => {
  const [managing, setManaging] = useState(false);
  const returnTarget = useRef<HTMLElement | null>(null);
  const actionRef = useRef<HTMLButtonElement>(null);

  const captureTrigger = () => {
    returnTarget.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };

  const start: typeof work.start = (...args) => {
    captureTrigger();
    work.start(...args);
  };

  const resume = () => {
    captureTrigger();
    work.resume();
  };

  const wasEditing = useRef(false);
  useEffect(() => {
    let frame: number | undefined;
    if (!editing && !managing && wasEditing.current && document.activeElement === document.body) {
      frame = requestAnimationFrame(() => {
        if (document.activeElement === document.body) {
          const target = returnTarget.current?.isConnected
            ? returnTarget.current
            : (actionRef.current ?? readingHeading.current);
          target?.focus();
        }
      });
    }
    wasEditing.current = editing || managing;
    return () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    };
  }, [editing, managing, readingHeading]);

  const startManaging = () => {
    captureTrigger();
    setManaging(true);
  };

  return {
    managing,
    actionRef,
    start,
    resume,
    startManaging: canManage ? startManaging : undefined,
    close: () => (managing ? setManaging(false) : work.close()),
  };
};

const ReviewFeedback = ({ work }: { work: ReturnType<typeof useReview> }) => {
  const { t } = useTranslation("reviews");
  const { error, refreshError, refresh, saved } = work;
  useEventToast(saved, { tone: "success", message: t("saved") });
  useToastWhile(
    refreshError && {
      tone: "warning",
      message: t(refreshError === "saved" ? "refreshError" : "refreshReadError"),
      action: { label: t("refresh"), onPress: () => void refresh() },
    },
  );
  return (
    <>
      {(error || refreshError) && (
        <div>
          <Divider strength="edge" spacing={0} />
          <div className={styles.workspaceFeedback}>
            {error && (
              <Notice appearance="inline" role="alert" tone="danger">
                {reviewError(t, error)}
              </Notice>
            )}
          </div>
        </div>
      )}
    </>
  );
};
