import { useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import type { ReviewerSummary } from "@merit/reviews/api";
import { type ReviewerProblem, type ReviewState } from "@merit/reviews/domain";
import { Button } from "@merit/ui/button";
import { Stack } from "@merit/ui/layout";
import { PersonIdentity } from "@merit/ui/person-identity";
import { Text } from "@merit/ui/text";
import { useToastWhile } from "@merit/ui/toast";

import {
  InviteReviewerDialog,
  ClearConflictDialog,
  RevokeAssignmentDialog,
} from "./management/manager-reviewer-dialogs";
import type { ManagerWork, ManagerError, ReviewRequest } from "./management/manager-reviewer-types";
import { canRevoke, ReviewerAssignment } from "./management/reviewer-assignment";
import styles from "./reviewer.module.css";

type ManagerReviewersProps = {
  readOnly?: boolean;
  reviews: ReviewState;
  work: ManagerWork;
};

const invalidErrors: Partial<Record<ReviewerProblem, ManagerError>> = {
  round_ended: "roundEnded",
  application_withdrawn: "applicationWithdrawn",
  workspace_membership_required: "reviewerMembershipRequired",
  contact_unavailable: "contactUnavailable",
  contact_email_required: "contactEmailRequired",
  manager_email_required: "managerEmailRequired",
  invitation_exists: "stale",
  request_unavailable: "stale",
  action_unavailable: "stale",
};

const managerError = (failure: ManagerWork["failure"]): ManagerError => {
  if (!failure) {
    return null;
  }
  if (failure.status === "invalid") {
    return invalidErrors[failure.error] ?? "inviteInvalid";
  }
  if (failure.status === "limited") {
    return "limited";
  }
  return failure.status === "conflict" ? "stale" : "unavailable";
};

const canClearConflict = (assignment: ReviewerSummary | undefined) =>
  assignment?.status === "conflict" && !assignment.endedAt;

/**
 * Keeps the dialog's subject while it closes, so its title and text do not empty mid-exit.
 * `key` changes on every opening; keying the dialog with it starts each one with fresh input.
 */
const useDialogTarget = <T,>(isEligible?: (target: T) => boolean) => {
  const [state, setState] = useState<{ target: T | null; isOpen: boolean; key: number }>({
    target: null,
    isOpen: false,
    key: 0,
  });
  const isOpen = state.isOpen && !!state.target && (isEligible?.(state.target) ?? true);
  useLayoutEffect(() => {
    if (state.isOpen && !isOpen) {
      setState((current) => ({ ...current, isOpen: false }));
    }
  }, [state.isOpen, isOpen]);

  return {
    ...state,
    isOpen,
    open: (target: T) => setState((current) => ({ target, isOpen: true, key: current.key + 1 })),
    close: () => setState((current) => ({ ...current, isOpen: false })),
  };
};

const useManagerFeedback = (work: ManagerWork, errorKey: ManagerError, dialogOpen: boolean) => {
  const { t } = useTranslation("reviewer");
  useToastWhile(
    work.refreshError && {
      tone: "warning",
      message: t(
        work.refreshError === "saved" ? "participationSavedRefreshError" : "participationReadError",
      ),
      action: { label: t("refresh"), onPress: () => void work.refresh() },
    },
  );
  // A failed action shows in its dialog while that dialog is open.
  useToastWhile(
    errorKey && !dialogOpen
      ? {
          tone: "danger",
          message: t(errorKey),
          action: { label: t("refresh"), onPress: () => void work.refresh() },
        }
      : null,
  );
};

export const ManagerReviewers = ({
  reviews,
  work,
  readOnly: readOnlyView = false,
}: ManagerReviewersProps) => {
  const { t } = useTranslation("reviewer");
  const errorKey = managerError(work.failure);
  const readOnly = readOnlyView || errorKey === "roundEnded";
  const inviting = useDialogTarget<ReviewRequest>();
  const revoking = useDialogTarget<ReviewerSummary>(
    (target) =>
      !readOnly &&
      work.assignments.some((assignment) => assignment.id === target.id && canRevoke(assignment)),
  );
  const clearing = useDialogTarget<ReviewerSummary>();
  const uninvited = reviews.requests.filter(
    (request) =>
      request.status === "outstanding" &&
      !work.assignments.some((assignment) => assignment.requestId === request.id),
  );
  useManagerFeedback(work, errorKey, inviting.isOpen || clearing.isOpen || revoking.isOpen);

  return (
    <Stack as="section" gap={3} aria-label={t("reviewerAccess")}>
      {work.loaded && !reviews.requests.length && <p>{t("noAssignments")}</p>}
      {!readOnly &&
        work.loaded &&
        uninvited.map((request) => (
          <UninvitedRequest
            key={request.id}
            request={request}
            isDisabled={work.pending}
            onInvite={() => inviting.open(request)}
          />
        ))}
      {work.assignments.length > 0 && (
        <Stack gap={4} divided="between">
          {work.assignments.map((assignment) => (
            <ReviewerAssignment
              key={assignment.id}
              assignment={assignment}
              readOnly={readOnly || Boolean(assignment.endedAt)}
              historySource={work.historySource?.(assignment)}
              work={work}
              onClear={() => clearing.open(assignment)}
              onRevoke={() => revoking.open(assignment)}
            />
          ))}
        </Stack>
      )}
      <InviteReviewerDialog
        key={`invite-${inviting.key}`}
        work={work}
        errorKey={errorKey}
        request={
          readOnly
            ? null
            : (uninvited.find((request) => request.id === inviting.target?.id) ?? null)
        }
        isOpen={inviting.isOpen}
        onClose={inviting.close}
      />
      <ClearConflictDialog
        key={`clear-${clearing.key}`}
        work={work}
        errorKey={errorKey}
        assignment={work.latestAfterConflict(clearing.target)}
        canClear={
          !readOnly &&
          canClearConflict(work.assignments.find((item) => item.id === clearing.target?.id))
        }
        isOpen={clearing.isOpen}
        onClose={clearing.close}
      />
      <RevokeAssignmentDialog
        assignment={work.latestAfterConflict(revoking.target)}
        isOpen={revoking.isOpen}
        onClose={revoking.close}
        errorKey={errorKey}
        work={work}
      />
    </Stack>
  );
};

const UninvitedRequest = ({
  request,
  isDisabled,
  onInvite,
}: {
  request: ReviewRequest;
  isDisabled: boolean;
  onInvite: () => void;
}) => {
  const { t } = useTranslation("reviewer");
  return (
    <div className={styles.assignmentRow}>
      <PersonIdentity name={request.reviewer} />
      <Text variant="supporting">{t("notInvited")}</Text>
      <Button variant="secondary" isDisabled={isDisabled} onPress={onInvite}>
        {t("invite")}
      </Button>
    </div>
  );
};
