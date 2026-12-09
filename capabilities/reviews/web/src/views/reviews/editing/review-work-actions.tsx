import type { TFunction } from "i18next";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import type { ReviewState } from "@merit/reviews/domain";
import { ActionMenu } from "@merit/ui/action-menu";
import { Button } from "@merit/ui/button";
import { Icon } from "@merit/ui/icon";
import { Inline } from "@merit/ui/layout";

import { type useManagerReviewers } from "../../../controllers/reviewer/use-manager-reviewers";
import { type useReview } from "../../../controllers/reviews/use-review";
import styles from "../review-work.module.css";
import { RequestPicker } from "./request-picker";
import { useRequestActionFocus } from "./use-request-action-focus";

export const recordingBlockedContactIds = (
  pending: ReviewState["requests"],
  participation: ReturnType<typeof useManagerReviewers>,
) =>
  pending
    .filter(
      (request) =>
        participation &&
        (!participation.loaded ||
          participation.assignments.some((assignment) => assignment.requestId === request.id)),
    )
    .map((request) => request.contactId);

export const useReviewItemActions = ({
  work,
  participation,
  start,
  disabled,
  workspaceSlug,
  readOnly,
  reviewHeading,
}: {
  work: ReturnType<typeof useReview>;
  participation: ReturnType<typeof useManagerReviewers>;
  start: ReturnType<typeof useReview>["start"];
  disabled: boolean;
  workspaceSlug: string;
  readOnly: boolean;
  reviewHeading: RefObject<HTMLHeadingElement | null>;
}) => {
  const requestFocus = useRequestActionFocus(work, reviewHeading);

  if (readOnly) {
    return {};
  }

  const blockedContacts = recordingBlockedContactIds(work.pending, participation);
  const actionsDisabled = disabled || work.editing || work.hasChangedDraft || work.saving;
  const participationUnloaded = Boolean(participation && !participation.loaded);
  const participationLoading = participationUnloaded && !participation?.refreshError;

  const assessmentActions = (assessment: ReviewState["assessments"][number]) => (
    <AssessmentActions
      assessment={assessment}
      canRecordFollowUp={!blockedContacts.includes(assessment.contactId)}
      work={work}
      onStart={start}
      disabled={actionsDisabled || participationLoading}
      reviewHeading={reviewHeading}
    />
  );

  const requestActions = (request: ReviewState["requests"][number]) => (
    <RequestActions
      request={request}
      canRecord={
        !work.reviewerAuthoredContactIds.includes(request.contactId) &&
        !blockedContacts.includes(request.contactId)
      }
      work={work}
      onStart={start}
      disabled={actionsDisabled || participationUnloaded}
      workspaceSlug={workspaceSlug}
      onCancel={requestFocus.cancel}
      onReplace={requestFocus.replaced}
    />
  );

  return { assessmentActions, requestActions };
};

const AssessmentActions = ({
  assessment,
  canRecordFollowUp,
  work,
  onStart,
  disabled,
  reviewHeading,
}: {
  assessment: ReviewState["assessments"][number];
  canRecordFollowUp: boolean;
  work: ReturnType<typeof useReview>;
  onStart: ReturnType<typeof useReview>["start"];
  disabled: boolean;
  reviewHeading: RefObject<HTMLHeadingElement | null>;
}) => {
  const { t } = useTranslation("reviews");
  const restoreFocus = useRef(false);
  const items = assessmentItems(assessment, work.pending, canRecordFollowUp, t);
  const hasActions = items.length > 0;
  useEffect(() => {
    if (hasActions || !restoreFocus.current) {
      return;
    }
    restoreFocus.current = false;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        reviewHeading.current?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [hasActions, reviewHeading]);

  if (!hasActions) {
    return null;
  }

  const requestFollowUp = () => {
    restoreFocus.current = Boolean(assessment.authorUserId);
    void work.requestFollowUp(assessment.contactId);
  };

  return (
    <ActionMenu
      label={t("reviewActions", { name: assessment.reviewer })}
      trigger={
        <Button
          variant="quiet"
          iconOnly
          aria-label={t("reviewActions", { name: assessment.reviewer })}
          isDisabled={disabled}
        >
          <Icon name="more" />
        </Button>
      }
      items={items}
      onAction={(action) =>
        action === "edit"
          ? onStart("edit", assessment.contactId, assessment.id)
          : action === "request"
            ? requestFollowUp()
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

export const ReviewToolbar = ({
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
  const { hasChangedDraft, editing, pending, saving, beginRequest } = work;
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
      {!editing &&
        (hasChangedDraft ? (
          <Button
            ref={actionRef}
            variant="secondary"
            data-draft
            isDisabled={disabled || saving}
            onPress={onResume}
          >
            {t("resume")}
          </Button>
        ) : requesting ? (
          <RequestPicker
            initiallyOpen
            workspaceSlug={workspaceSlug}
            disabledContactIds={pending.map((request) => request.contactId)}
            trigger={add}
            awaitingCurrent={work.awaitingCurrent}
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
        ))}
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
  canRecord,
  disabled,
  onStart,
  work,
  workspaceSlug,
  onCancel,
  onReplace,
}: {
  request: ReviewState["requests"][number];
  canRecord: boolean;
  onStart: ReturnType<typeof useReview>["start"];
  disabled: boolean;
  work: ReturnType<typeof useReview>;
  workspaceSlug: string;
  onCancel: (requestId: string, trigger: HTMLButtonElement | null) => Promise<void>;
  onReplace: (requestId: string) => void;
}) => {
  const { t } = useTranslation("reviews");
  const { replacementId, pending, closeReplacement, beginRequest, replaceRequest } = work;
  const trigger = useRef<HTMLButtonElement>(null);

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
            awaitingCurrent={work.awaitingCurrent}
            onBegin={() => {
              const replace = beginRequest(request.id);
              return async (contactId, id) => {
                const failure = await replace(contactId, id);
                if (!failure) {
                  onReplace(request.id);
                }
                return failure;
              };
            }}
          />
        ) : (
          <ActionMenu
            label={t("requestActions", { name: request.reviewer })}
            trigger={
              <Button
                ref={trigger}
                variant="quiet"
                iconOnly
                aria-label={t("requestActions", { name: request.reviewer })}
                isDisabled={disabled}
              >
                <Icon name="more" />
              </Button>
            }
            items={[
              ...(canRecord ? [{ id: "record", label: t("record"), icon: "edit" as const }] : []),
              { id: "replace", label: t("replace"), icon: "people" },
              { id: "cancel", label: t("cancelRequest"), icon: "close" },
            ]}
            onAction={(action) => {
              if (action === "record") {
                onStart("record", request.contactId);
              } else if (action === "replace") {
                replaceRequest(request.id);
              } else {
                void onCancel(request.id, trigger.current);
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
  canRecordFollowUp: boolean,
  t: TFunction<"reviews">,
) => [
  ...(!assessment.authorUserId ? [{ id: "edit", label: t("edit") }] : []),
  ...(!assessment.authorUserId && canRecordFollowUp
    ? [{ id: "followUp", label: t("followUp") }]
    : []),
  ...(!pending.some((request) => request.contactId === assessment.contactId)
    ? [{ id: "request", label: t("requestFollowUp") }]
    : []),
];
