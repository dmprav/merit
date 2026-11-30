import type { TFunction } from "i18next";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import { calendarDateSchema } from "@merit/dates";
import { ConflictBanner, RetainedDraftNotice } from "@merit/forms";
import { useFormat } from "@merit/i18n/format";
import { parseMoneyInput } from "@merit/money/input";
import { assessmentPositionSchema, type ReviewState } from "@merit/reviews/domain";
import { ActionMenu } from "@merit/ui/action-menu";
import { ActionProvenance } from "@merit/ui/action-provenance";
import { Button } from "@merit/ui/button";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { DialogContent } from "@merit/ui/dialog";
import { Divider } from "@merit/ui/divider";
import { EditorLoading } from "@merit/ui/editor-loading";
import { Icon } from "@merit/ui/icon";
import { Inline } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { ReferencePane, ReferenceWorkspace, WorkPane } from "@merit/ui/reference-workspace";
import { useEventToast, useToastWhile } from "@merit/ui/toast";

import type { ReviewProps, ReviewData } from "../../contracts/reviews";
import { useManagerReviewers } from "../../controllers/reviewer/use-manager-reviewers";
import type { ReviewDraft, ReviewFormValues } from "../../controllers/reviews/drafts";
import { useReview } from "../../controllers/reviews/use-review";
import { valuesFromContent } from "../../controllers/reviews/values";
import { ManagerReviewers } from "../reviewer/manager-reviewers";
import { reviewPositionKeys } from "./assessment-outcome";
import { reviewError } from "./messages";
import { RequestPicker } from "./request-picker";
import { ReviewContent } from "./review-content";
import { ReviewForm } from "./review-form";
import type { ReviewWorkProps, ReviewWorkspace } from "./review-work";
import styles from "./review-work.module.css";
import type { ReviewReading } from "./use-review-reading";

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

  const itemActions = reviewItemActions(
    work,
    participation,
    start,
    taskDisabled,
    data.workspaceSlug,
    readOnly,
  );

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

  const slots = {
    content,
    reading,
    editor,
    feedback: readOnly ? <RetainedReview work={work} ended /> : <ReviewFeedback work={work} />,
    active,
    fill: editing,
    editorTitle,
    editorCloseAction,
    actions,
  };
  return children ? children(slots) : <ReviewWorkspaceFrame {...slots} />;
};

const reviewItemActions = (
  work: ReturnType<typeof useReview>,
  participation: ReturnType<typeof useManagerReviewers>,
  start: ReturnType<typeof useReview>["start"],
  disabled: boolean,
  workspaceSlug: string,
  readOnly: boolean,
) => {
  if (readOnly) {
    return {};
  }

  const assessmentActions = (assessment: ReviewState["assessments"][number]) => (
    <AssessmentActions assessment={assessment} work={work} onStart={start} disabled={disabled} />
  );

  const requestActions = (request: ReviewState["requests"][number]) => (
    <RequestActions
      request={request}
      assigned={Boolean(
        participation?.assignments.some((assignment) => assignment.requestId === request.id),
      )}
      work={work}
      onStart={start}
      disabled={disabled || Boolean(participation && !participation.loaded)}
      workspaceSlug={workspaceSlug}
    />
  );

  return { assessmentActions, requestActions };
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
    <ReferenceWorkspace after={feedback}>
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

const ReviewTaskClose = ({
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

const ReviewTaskEditor = ({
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
      <ReviewEditor work={work} application={application} round={round} data={data} />
    )}
    {managing && participation && (
      <ManagerReviewers reviews={work.state} work={participation} readOnly={readOnly} />
    )}
  </>
);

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

const AssessmentActions = ({
  assessment,
  work,
  onStart,
  disabled,
}: {
  assessment: ReviewState["assessments"][number];
  work: ReturnType<typeof useReview>;
  onStart: ReturnType<typeof useReview>["start"];
  disabled: boolean;
}) => {
  const { t } = useTranslation("reviews");
  return (
    <ActionMenu
      label={t("reviewActions", { name: assessment.reviewer })}
      trigger={
        <Button
          variant="quiet"
          iconOnly
          aria-label={t("reviewActions", { name: assessment.reviewer })}
          isDisabled={disabled || Boolean(work.draft) || work.saving}
        >
          <Icon name="more" />
        </Button>
      }
      items={assessmentItems(assessment, work.pending, t)}
      onAction={(action) =>
        action === "edit"
          ? onStart("edit", assessment.contactId, assessment.id)
          : action === "request"
            ? void work.requestFollowUp(assessment.contactId)
            : onStart("record", assessment.contactId)
      }
    />
  );
};

type ReviewActionsProps = {
  onStart: ReturnType<typeof useReview>["start"];
  onResume: () => void;
  actionRef: RefObject<HTMLButtonElement | null>;
  work: ReturnType<typeof useReview>;
  workspaceSlug: string;
  disabled: boolean;
  onManage?: () => void;
};

const ReviewToolbar = ({
  readOnly,
  actionRef,
  onManage,
  ...props
}: ReviewActionsProps & { readOnly: boolean }) => {
  const { t } = useTranslation("reviews");
  if (readOnly) {
    return onManage ? (
      <Button variant="quiet" ref={actionRef} onPress={onManage}>
        {t("reviewerAssignments")}
      </Button>
    ) : null;
  }
  return <ReviewActions {...props} actionRef={actionRef} onManage={onManage} />;
};

const ReviewActions = ({
  work,
  workspaceSlug,
  disabled,
  onManage,
  actionRef,
  onStart,
  onResume,
}: ReviewActionsProps) => {
  const { t } = useTranslation("reviews");
  const { draft, editing, pending, saving, beginRequest } = work;
  // Choosing to request a review swaps the menu for the request picker on the same trigger.
  const [requesting, setRequesting] = useState(false);
  // The menu's trigger replaces the picker's, so keep focus on the Add control. Wait for React to
  // commit the swap: until then the ref still holds the picker's trigger it is about to remove.
  const restoreAdd = useRef(false);
  useEffect(() => {
    if (!restoreAdd.current || requesting) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      restoreAdd.current = false;
      actionRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  });
  const add = (
    <Button ref={actionRef} variant="quiet" isDisabled={disabled || saving}>
      <Icon name="add" />
      {t("add")}
    </Button>
  );

  return (
    <Inline gap={1}>
      {draft ? (
        !editing && (
          <Button
            ref={actionRef}
            variant="secondary"
            data-draft
            isDisabled={disabled || saving}
            onPress={onResume}
          >
            {t("resume")}
          </Button>
        )
      ) : requesting ? (
        <RequestPicker
          initiallyOpen
          workspaceSlug={workspaceSlug}
          disabledContactIds={pending.map((request) => request.contactId)}
          trigger={add}
          onBegin={beginRequest}
          onClose={() => {
            restoreAdd.current = true;
            setRequesting(false);
          }}
        />
      ) : (
        <ActionMenu
          label={t("addMenu")}
          trigger={add}
          items={[
            { id: "request", label: t("request"), icon: "people" },
            { id: "record", label: t("record"), icon: "edit" },
          ]}
          onAction={(action) => {
            if (action === "request") {
              setRequesting(true);
            } else {
              onStart("record");
            }
          }}
        />
      )}
      {onManage && (
        <Button variant="quiet" isDisabled={disabled || editing || saving} onPress={onManage}>
          {t("manageReviews")}
        </Button>
      )}
    </Inline>
  );
};

const RequestActions = ({
  request,
  assigned,
  disabled,
  onStart,
  work,
  workspaceSlug,
}: {
  request: ReviewState["requests"][number];
  assigned: boolean;
  onStart: ReturnType<typeof useReview>["start"];
  disabled: boolean;
  work: ReturnType<typeof useReview>;
  workspaceSlug: string;
}) => {
  const { t } = useTranslation("reviews");
  const {
    draft,
    saving,
    replacementId,
    pending,
    closeReplacement,
    beginRequest,
    replaceRequest,
    cancelRequest,
  } = work;

  return (
    <div className={styles.requestActions}>
      <Inline>
        {replacementId === request.id ? (
          <RequestPicker
            initiallyOpen
            replacing
            workspaceSlug={workspaceSlug}
            disabledContactIds={pending.map((item) => item.contactId)}
            onClose={closeReplacement}
            trigger={
              <Button variant="quiet" iconOnly aria-label={t("replace")}>
                <Icon name="more" />
              </Button>
            }
            onBegin={() => beginRequest(request.id)}
          />
        ) : (
          <ActionMenu
            label={t("requestActions", { name: request.reviewer })}
            trigger={
              <Button
                variant="quiet"
                iconOnly
                aria-label={t("requestActions", { name: request.reviewer })}
                isDisabled={disabled || Boolean(draft) || saving}
              >
                <Icon name="more" />
              </Button>
            }
            items={[
              ...(assigned ? [] : [{ id: "record", label: t("record"), icon: "edit" as const }]),
              { id: "replace", label: t("replace"), icon: "people" },
              { id: "cancel", label: t("cancelRequest"), icon: "close" },
            ]}
            onAction={(action) => {
              if (action === "record") {
                onStart("record", request.contactId);
              } else if (action === "replace") {
                replaceRequest(request.id);
              } else {
                void cancelRequest(request.id);
              }
            }}
          />
        )}
      </Inline>
    </div>
  );
};

const assessmentItems = (
  assessment: ReviewState["assessments"][number],
  pending: ReviewState["requests"],
  t: TFunction<"reviews">,
) => [
  ...(!assessment.authorUserId ? [{ id: "edit", label: t("edit") }] : []),
  { id: "followUp", label: t("followUp") },
  ...(!pending.some((request) => request.contactId === assessment.contactId)
    ? [{ id: "request", label: t("requestFollowUp") }]
    : []),
];

const ReviewEditor = ({
  work,
  application,
  round,
  data,
}: {
  work: ReturnType<typeof useReview>;
  application: ReviewProps["application"];
  round: ReviewProps["round"];
  data: ReviewData;
}) => {
  const { t } = useTranslation("reviews");
  const {
    draft,
    draftReset,
    close,
    conflict,
    missingTarget,
    discard,
    keepDraft,
    loadLatest,
    saving,
    state,
    versions,
    updateValues,
    saveDraft,
  } = work;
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
        <RetainedReview work={work} />
      </DialogContent>
    );
  }
  return (
    <ReviewForm
      key={`${draft.id}:${draftReset}`}
      draft={draft}
      followUp={state.assessments.some((item) => item.contactId === draft.values.contactId)}
      workspaceSlug={data.workspaceSlug}
      versions={[...versions]
        .sort((a, b) => b - a)
        .map((version) => ({
          id: String(version),
          label: t(version === application.version ? "currentVersion" : "version", { version }),
        }))}
      criteriaHistory={round.criteriaHistory}
      isConflict={conflict}
      beforeFields={
        conflict && (
          <ReviewConflictBanner
            draft={draft}
            state={state}
            onKeepDraft={keepDraft}
            onLoadLatest={loadLatest}
            isDisabled={saving}
          />
        )
      }
      onChange={updateValues}
      onDiscard={discard}
      onClose={close}
      onSave={saveDraft}
    />
  );
};

const RetainedReview = ({
  work,
  ended = false,
}: {
  work: ReturnType<typeof useReview>;
  ended?: boolean;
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
      title={t(ended ? "unsavedAssessment" : "retainedTitle")}
      message={t(ended ? "roundEndedDraft" : "assessmentUnavailable")}
      textToCopy={text}
      isDisabled={work.saving}
      onDiscard={work.discard}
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

const ReviewConflictBanner = ({
  draft,
  state,
  onKeepDraft,
  onLoadLatest,
  isDisabled,
}: {
  draft: ReviewDraft;
  state: ReviewState;
  onKeepDraft: () => void;
  onLoadLatest: () => void;
  isDisabled: boolean;
}) => {
  const { t } = useTranslation("reviews");
  const { timestamp } = useFormat();
  const assessment = state.assessments.findLast((item) =>
    draft.mode === "edit" ? item.id === draft.id : item.contactId === draft.values.contactId,
  );
  const request = state.requests.find(
    (item) => item.contactId === draft.values.contactId && item.status === "outstanding",
  );
  const version = assessment?.versions.at(-1);
  const recorder = version?.recorder ?? null;

  return (
    <ConflictBanner
      title={t("conflictTitle")}
      message={t("conflict")}
      attribution={
        recorder ? (
          <>
            {t("recordedBy", { name: recorder.name })},{" "}
            <time dateTime={recorder.recordedAt}>
              {timestamp(recorder.recordedAt, { timeZone: "UTC" })} UTC
            </time>
            {recorder.provenance?.interface === "mcp" && (
              <>
                {", "}
                <ActionProvenance value={recorder.provenance} />
              </>
            )}
          </>
        ) : undefined
      }
      keepMine={{ label: t("keepDraft"), onPress: onKeepDraft }}
      useSaved={{ label: t("useSaved"), onPress: onLoadLatest }}
      isDisabled={isDisabled}
      latest={{
        toggleLabel: t("viewLatest"),
        hideLabel: t("hideLatest"),
        heading: t("savedWork"),
        children: <LatestAssessmentPreview assessment={assessment} request={request} />,
      }}
    />
  );
};

const LatestAssessmentPreview = ({
  assessment,
  request,
}: {
  assessment: ReviewState["assessments"][number] | undefined;
  request: ReviewState["requests"][number] | undefined;
}) => {
  const { t } = useTranslation(["reviews"]);
  const version = assessment?.versions.at(-1);
  if (!assessment || !version) {
    return (
      <DescriptionList>
        <DescriptionListItem label={t("reviewer")}>
          {request ? request.reviewer : t("noMatchingRecord")}
        </DescriptionListItem>
      </DescriptionList>
    );
  }

  return <LatestAssessmentDetails assessment={assessment} version={version} />;
};

const formatRecordedObservations = (observations: { criterion: string; text: string }[]) =>
  observations
    .filter((item) => item.text.trim())
    .map((item) => `${item.criterion}\n${item.text}`)
    .join("\n\n");

const resolveReviewPosition = (position: string) => {
  const parsed = assessmentPositionSchema.safeParse(position);
  return parsed.success ? parsed.data : null;
};

const formatLatestVersionLabel = (
  t: (key: string, options?: { version: string }) => string,
  value: string | undefined,
) => (value && value !== "unknown" ? t("version", { version: value }) : t("unknown"));

const LatestAssessmentDetails = ({
  assessment,
  version,
}: {
  assessment: ReviewState["assessments"][number];
  version: ReviewState["assessments"][number]["versions"][number];
}) => {
  const { t } = useTranslation(["reviews", "reviewGrant"]);
  const { money, calendarDate } = useFormat();
  const values = {
    ...valuesFromContent(version.content, assessment.contactId),
    note: version.note,
  };
  const amount = parseMoneyInput(values.amount);
  const position = resolveReviewPosition(values.position);
  const observations = formatRecordedObservations(values.observations);
  const formattedDate = calendarDateSchema.safeParse(values.date).success
    ? calendarDate(values.date)
    : values.date || t("unknown");

  return (
    <DescriptionList>
      <DescriptionListItem label={t("reviewer")}>{assessment.reviewer}</DescriptionListItem>
      <DescriptionListItem label={t("position")}>
        {position ? t(reviewPositionKeys[position], { ns: "reviewGrant" }) : t("notStated")}
      </DescriptionListItem>
      <DescriptionListItem label={t("amount")}>
        {amount ? money(amount) : values.amount || t("notStated")}
      </DescriptionListItem>
      <DescriptionListItem label={t("assessmentDate")}>{formattedDate}</DescriptionListItem>
      <DescriptionListItem label={t("applicationVersion")}>
        {formatLatestVersionLabel(t, values.applicationVersion)}
      </DescriptionListItem>
      <DescriptionListItem label={t("criteriaVersion")}>
        {formatLatestVersionLabel(t, values.criteriaVersion)}
      </DescriptionListItem>
      <DescriptionListItem label={t("reasoning")}>
        {values.reasoning || t("notStated")}
      </DescriptionListItem>
      {observations && (
        <DescriptionListItem label={t("observations")}>{observations}</DescriptionListItem>
      )}
      {values.note && <DescriptionListItem label={t("note")}>{values.note}</DescriptionListItem>}
    </DescriptionList>
  );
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
