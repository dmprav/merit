import { useLayoutEffect, useRef, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { Form, FormActions, FormDateField, FormDialog, FormTextField, useForm } from "@merit/forms";
import type { PageSource } from "@merit/query/contracts";
import { RemotePagedContent } from "@merit/query/pages";
import type { ReviewerEvent } from "@merit/reviews/api";
import type { ReviewerSummary } from "@merit/reviews/api";
import {
  isInvitationExpired,
  type ReviewerProblem,
  type ReviewerStatus,
  type ReviewState,
  type ReviewAuditAction,
  type reviewAuditActions,
} from "@merit/reviews/domain";
import { ActionMenu } from "@merit/ui/action-menu";
import { Attribution } from "@merit/ui/attribution";
import { Badge } from "@merit/ui/badge";
import { Button } from "@merit/ui/button";
import { ConfirmationDialog } from "@merit/ui/confirmation-dialog";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Icon } from "@merit/ui/icon";
import { Inline, Reading, Stack } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { PagedContent } from "@merit/ui/paged-content";
import { PersonIdentity } from "@merit/ui/person-identity";
import { useReadingNavigation } from "@merit/ui/reference-workspace";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";
import { Timeline, TimelineEntry } from "@merit/ui/timeline";
import { CalendarDate } from "@merit/ui/timestamp";
import { useToastWhile } from "@merit/ui/toast";

import type { useManagerReviewers } from "../../controllers/reviewer/use-manager-reviewers";
import type { en } from "./messages.en.ts";
import styles from "./reviewer.module.css";

type ManagerReviewersProps = {
  readOnly?: boolean;
  reviews: ReviewState;
  work: ManagerWork;
};

type ManagerWork = NonNullable<ReturnType<typeof useManagerReviewers>>;

type ManagerError =
  | "limited"
  | "inviteInvalid"
  | "reviewerMembershipRequired"
  | "contactUnavailable"
  | "contactEmailRequired"
  | "managerEmailRequired"
  | "stale"
  | "applicationWithdrawn"
  | "roundEnded"
  | "unavailable"
  | null;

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

type ReviewRequest = ReviewState["requests"][number];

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

const canRevoke = (assignment: ReviewerSummary) =>
  !assignment.endedAt && !["cancelled", "declined"].includes(assignment.status);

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

const RevokeAssignmentDialog = ({
  assignment,
  isOpen,
  onClose,
  errorKey,
  work,
}: {
  assignment: ReviewerSummary | null;
  isOpen: boolean;
  onClose: () => void;
  errorKey: ManagerError;
  work: ManagerWork;
}) => {
  const { t } = useTranslation("reviewer");
  return (
    <ConfirmationDialog
      title={t("revokeTitle", { name: assignment?.reviewer ?? "" })}
      description={t("revokeHelp")}
      cancelLabel={t("cancel")}
      confirmLabel={t("revoke")}
      intent="destructive"
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      isPending={work.pending}
      error={errorKey ? t(errorKey) : null}
      onConfirm={async () => {
        if (assignment && canRevoke(assignment) && (await work.manage(assignment, "cancel"))) {
          onClose();
        }
      }}
    />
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

type AssignmentState = {
  label: `status.${ReviewerStatus}` | `invitationState.${keyof typeof en.invitationState}`;
  tone: "neutral" | "warning" | "danger";
  /** The invitation cannot reach the reviewer until it is resent. */
  needsResend: boolean;
};

/** Combines status, delivery, and expiry so the badge names what the manager must know first. */
const assignmentState = (assignment: ReviewerSummary): AssignmentState => {
  if (isInvitationExpired(assignment)) {
    return {
      label: "invitationState.expired",
      tone: "warning",
      needsResend: true,
    };
  }
  if (assignment.status === "invited" && assignment.delivery === "failed") {
    return {
      label: "invitationState.undelivered",
      tone: "danger",
      needsResend: true,
    };
  }
  if (assignment.status === "invited") {
    return {
      label: "status.invited",
      tone: "neutral",
      needsResend: false,
    };
  }
  return {
    label: `status.${assignment.status}`,
    tone: assignment.status === "conflict" ? "warning" : "neutral",
    needsResend: false,
  };
};

type AssignmentProps = {
  readOnly: boolean;
  historySource?: PageSource<ReviewerEvent>;
  assignment: ManagerWork["assignments"][number];
  work: ManagerWork;
  onClear: () => void;
  onRevoke: () => void;
};

const ReviewerAssignment = ({
  assignment,
  work,
  onClear,
  onRevoke,
  readOnly,
  historySource,
}: AssignmentProps) => {
  const { t } = useTranslation("reviewer");
  const state = assignmentState(assignment);
  const {
    destination: historyOpen,
    heading: historyHeading,
    root,
    open,
    back,
  } = useReadingNavigation<true>();
  const historyTrigger = useRef<HTMLButtonElement>(null);
  return (
    <section ref={root} className={styles.assignment} aria-label={assignment.reviewer}>
      {historyOpen ? (
        <Stack gap={4}>
          <Button variant="quiet" alignment="start" onPress={back}>
            {t("backToReviewers")}
          </Button>
          <div>
            <SectionHeader
              level={3}
              headingRef={historyHeading}
              title={t("historyFor", { name: assignment.reviewer })}
            />
            <AssignmentHistory history={assignment.history ?? []} source={historySource} />
          </div>
        </Stack>
      ) : (
        <Stack gap={3}>
          <div className={styles.assignmentRow}>
            <PersonIdentity name={assignment.reviewer} description={assignment.email} />
            <AssignmentActions
              assignment={assignment}
              readOnly={readOnly}
              work={work}
              triggerRef={historyTrigger}
              onClear={onClear}
              onRevoke={onRevoke}
              onHistory={() => {
                open(true, () => historyTrigger.current);
              }}
            />
            <AssignmentFacts assignment={assignment} state={state} />
          </div>
          {assignment.conflict && (
            <Reading as="p">
              <Text variant="supporting">{t("reportedConflict")}: </Text>
              {assignment.conflict}
            </Reading>
          )}
          {assignment.notification && assignment.notification !== "sent" && (
            <Notice
              appearance="inline"
              tone="warning"
              actions={
                !readOnly && (
                  <Button
                    variant="quiet"
                    isDisabled={work.pending}
                    onPress={() => void work.manage(assignment, "retry_notification")}
                  >
                    {t("retryNotification")}
                  </Button>
                )
              }
            >
              {t("notificationFailed")}
            </Notice>
          )}
        </Stack>
      )}
    </section>
  );
};

const AssignmentFacts = ({
  assignment,
  state,
}: {
  assignment: ReviewerSummary;
  state: AssignmentState;
}) => {
  const { t } = useTranslation("reviewer");
  return (
    <div className={styles.assignmentFacts}>
      <DescriptionList layout="columns">
        <DescriptionListItem label={t("participation")}>
          <Badge tone={assignment.status === "conflict" ? "warning" : "neutral"}>
            {t(
              assignment.status === "invited" &&
                (state.needsResend || assignment.delivery !== "sent")
                ? "notAccepted"
                : `status.${assignment.status}`,
            )}
          </Badge>
        </DescriptionListItem>
        <DescriptionListItem label={t("due")}>
          {assignment.dueDate ? <CalendarDate value={assignment.dueDate} /> : t("noDue")}
        </DescriptionListItem>
        {assignment.status === "invited" && (
          <DescriptionListItem label={t("delivery")}>
            {state.needsResend ? (
              <Badge tone={state.tone}>{t(state.label)}</Badge>
            ) : (
              t(assignment.delivery === "sent" ? "invitationSent" : "invitationPending")
            )}
          </DescriptionListItem>
        )}
      </DescriptionList>
    </div>
  );
};

const AssignmentHistory = ({
  history,
  source,
}: {
  history: ReviewerEvent[];
  source?: PageSource<ReviewerEvent>;
}) => {
  const { t } = useTranslation("reviewer");
  return (
    <RemotePagedContent source={source} entries={history} active>
      {(page) => (
        <PagedContent {...page}>
          {(entries) => (
            <Timeline>
              {/* Newest first: the latest change usually explains the current status. */}
              {entries.map((event, index) => (
                <TimelineEntry
                  key={index}
                  headingLevel={4}
                  title={t(`event.${eventLabel(event.action)}`)}
                  attribution={<Attribution actor={event.actor} recordedAt={event.at} />}
                >
                  {event.note && <Reading as="p">{event.note}</Reading>}
                </TimelineEntry>
              ))}
            </Timeline>
          )}
        </PagedContent>
      )}
    </RemotePagedContent>
  );
};

const AssignmentActions = ({
  assignment,
  work,
  onClear,
  onRevoke,
  onHistory,
  readOnly,
  triggerRef,
}: AssignmentProps & { onHistory: () => void; triggerRef: Ref<HTMLButtonElement> }) => {
  const { t } = useTranslation("reviewer");
  const items = [
    ...(!readOnly && assignment.status === "invited" ? [{ id: "resend", label: t("resend") }] : []),
    ...(!readOnly && canRevoke(assignment) ? [{ id: "revoke", label: t("revoke") }] : []),
    { id: "history", label: t("recordHistory") },
  ];
  return (
    <Inline>
      {!readOnly && assignment.status === "conflict" && (
        <Button variant="secondary" isDisabled={work.pending} onPress={onClear}>
          {t("clearConflict")}
        </Button>
      )}
      {!readOnly && assignment.status === "cancelled" && (
        <Button
          variant="secondary"
          isDisabled={work.pending}
          onPress={() => void work.manage(assignment, "reinstate")}
        >
          {t("reinstate")}
        </Button>
      )}
      <ActionMenu
        label={t("reviewerActions", { name: assignment.reviewer })}
        trigger={
          <Button
            ref={triggerRef}
            variant="quiet"
            iconOnly
            isDisabled={work.pending}
            aria-label={t("reviewerActions", { name: assignment.reviewer })}
          >
            <Icon name="more" />
          </Button>
        }
        items={items}
        onAction={(action) => {
          if (action === "history") {
            onHistory();
          } else if (action === "revoke") {
            onRevoke();
          } else {
            void work.manage(assignment, "resend");
          }
        }}
      />
    </Inline>
  );
};

type DialogProps<T> = {
  work: ManagerWork;
  errorKey: ManagerError;
  isOpen: boolean;
  onClose: () => void;
} & T;

const InviteReviewerDialog = ({
  work,
  errorKey,
  request,
  isOpen,
  onClose,
}: DialogProps<{ request: ReviewRequest | null }>) => {
  const { t } = useTranslation("reviewer");
  const { form, submission } = useForm({
    defaultValues: { due: "" },
    schema: z.object({ due: z.union([z.literal(""), z.iso.date(t("dateInvalid"))]) }),
    onSubmit: async ({ due }) => {
      if (request && (await work.invite(request.id, due || null))) {
        onClose();
      }
      return null;
    },
    submitErrorMessage: t("unavailable"),
  });
  const status = {
    ...submission,
    isSubmitting: submission.isSubmitting || work.pending,
    error: errorKey ? t(errorKey) : submission.error,
  };
  return (
    <FormDialog
      title={t("invite")}
      context={request?.reviewer}
      trigger={null}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      isDismissDisabled={status.isSubmitting}
    >
      <Form
        label={t("invite")}
        submission={status}
        actions={
          <FormActions
            submission={status}
            onCancel={onClose}
            cancelLabel={t("cancel")}
            isSubmitDisabled={!request}
            submitLabel={t("invite")}
            submittingLabel={t("sending")}
          />
        }
      >
        <form.Field name="due">
          {(field) => <FormDateField field={field} label={t("due")} />}
        </form.Field>
      </Form>
    </FormDialog>
  );
};

const ClearConflictDialog = ({
  canClear,
  work,
  errorKey,
  assignment,
  isOpen,
  onClose,
}: DialogProps<{ assignment: ReviewerSummary | null; canClear: boolean }>) => {
  const { t } = useTranslation("reviewer");
  const { form, submission } = useForm({
    defaultValues: { resolution: "" },
    schema: z.object({ resolution: z.string().trim().min(1, t("resolutionRequired")).max(2000) }),
    onSubmit: async ({ resolution }) => {
      if (canClear && assignment && (await work.manage(assignment, "clear_conflict", resolution))) {
        onClose();
      }
      return null;
    },
    submitErrorMessage: t("unavailable"),
  });
  const status = {
    ...submission,
    isSubmitting: submission.isSubmitting || work.pending,
    error: errorKey ? t(errorKey) : submission.error,
  };
  return (
    <FormDialog
      title={t("clearConflict")}
      context={assignment?.reviewer}
      trigger={null}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      isDismissDisabled={status.isSubmitting}
    >
      <Form
        label={t("clearConflict")}
        submission={status}
        actions={
          <FormActions
            submission={status}
            onCancel={onClose}
            cancelLabel={t("cancel")}
            isSubmitDisabled={!canClear}
            submitLabel={t("clearConflict")}
            submittingLabel={t("working")}
          />
        }
      >
        {assignment?.conflict && (
          <DescriptionList>
            <DescriptionListItem label={t("reportedConflict")}>
              <Reading as="p">{assignment.conflict}</Reading>
            </DescriptionListItem>
          </DescriptionList>
        )}
        <p>{t("clearConflictHelp", { name: assignment?.reviewer ?? "" })}</p>
        <form.Field name="resolution">
          {(field) => (
            <FormTextField
              field={field}
              label={t("resolution")}
              isRequired
              multiline
              rows={3}
              maxLength={2000}
            />
          )}
        </form.Field>
      </Form>
    </FormDialog>
  );
};

type AssignmentAction =
  | Extract<ReviewAuditAction, `review_assignment.${string}`>
  | (typeof reviewAuditActions)["assessmentSubmitted" | "assessmentAmended"];

/** Every action recorded with an assignment: its participation and the reviewer's submissions. */
const eventLabelKeys = {
  "review_assignment.invited": "invite",
  "review_assignment.invitation_renewed": "resend",
  "review_assignment.accepted": "accept",
  "review_assignment.declined": "decline",
  "review_assignment.withdrawn": "withdrawn",
  "review_assignment.conflict_reported": "report_conflict",
  "review_assignment.conflict_cleared": "clear_conflict",
  "review_assignment.access_ended": "cancel",
  "review_assignment.reinstated": "reinstate",
  "assessment.submitted": "submit",
  "assessment.amended": "amend",
} as const satisfies Record<AssignmentAction, string>;

const eventLabels: ReadonlyMap<string, (typeof eventLabelKeys)[AssignmentAction]> = new Map(
  Object.entries(eventLabelKeys),
);

const eventLabel = (action: string) => eventLabels.get(action) ?? "changed";
