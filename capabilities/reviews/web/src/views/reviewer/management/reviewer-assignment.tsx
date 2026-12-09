import { useRef, type Ref } from "react";
import { useTranslation } from "react-i18next";

import type { PageSource } from "@merit/query/contracts";
import { RemotePagedContent } from "@merit/query/pages";
import type { ReviewerEvent, ReviewerSummary } from "@merit/reviews/api";
import {
  isInvitationExpired,
  type ReviewerStatus,
  type ReviewAuditAction,
  type reviewAuditActions,
} from "@merit/reviews/domain";
import { ActionMenu } from "@merit/ui/action-menu";
import { Attribution } from "@merit/ui/attribution";
import { Badge } from "@merit/ui/badge";
import { Button } from "@merit/ui/button";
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

import type { en } from "../messages.en.ts";
import styles from "../reviewer.module.css";
import type { ManagerWork } from "./manager-reviewer-types";

export const canRevoke = (assignment: ReviewerSummary) =>
  !assignment.endedAt && !["cancelled", "declined"].includes(assignment.status);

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
  onReinstate: () => void;
  onRevoke: () => void;
};

export const ReviewerAssignment = ({
  assignment,
  work,
  onClear,
  onReinstate,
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
              onReinstate={onReinstate}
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
  onReinstate,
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
          onPress={async () => {
            if (await work.manage(assignment, "reinstate")) {
              onReinstate();
            }
          }}
        >
          {t("reinstate")}
        </Button>
      )}
      <ActionMenu
        label={t("reviewerActions", { name: assignment.reviewer })}
        trigger={
          <Button
            ref={triggerRef}
            data-assignment-actions={assignment.id}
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
