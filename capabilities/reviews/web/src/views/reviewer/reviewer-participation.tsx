import { type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import { useFormat } from "@merit/i18n/format";
import { Button } from "@merit/ui/button";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Divider } from "@merit/ui/divider";
import { Inline, Reading, Stack } from "@merit/ui/layout";
import { Link } from "@merit/ui/link";
import { PageHeader } from "@merit/ui/page-header";
import { Panel } from "@merit/ui/panel";
import { Text } from "@merit/ui/text";

import { RetainedDraft } from "./reviewer-draft-form";
import { ReviewerFeedback, type ReviewerWork } from "./reviewer-feedback";
import styles from "./reviewer.module.css";

export const ReviewerParticipation = ({
  work,
  heading,
  expired,
  retainedReport,
  retainedDraftRef,
  onDecline,
  onConflict,
}: {
  work: ReviewerWork;
  heading: RefObject<HTMLHeadingElement | null>;
  expired: boolean;
  retainedReport: ReactNode;
  retainedDraftRef: RefObject<HTMLElement | null>;
  onDecline: () => void;
  onConflict: () => void;
}) => {
  const { t } = useTranslation("reviewer");
  const assignment = work.page.assignment;
  const format = useFormat();
  const invited = work.canRespond("accept");
  const ended = ["cancelled", "declined"].includes(assignment.status);
  const statusTitleKey =
    assignment.status === "invited" ? "invitation" : (`status.${assignment.status}` as const);
  const title = t(expired ? "invitationState.expired" : statusTitleKey);
  return (
    <Panel as="section" padding={6} aria-label={title}>
      <PageHeader
        density="compact"
        kicker={assignment.organization}
        title={title}
        headingRef={heading}
      />
      <Stack gap={5}>
        <Stack gap={3}>
          <div>
            <Text as="p" variant="emphasis">
              {assignment.applicationTitle}
            </Text>
            <Text as="p" variant="supporting">
              {assignment.applicant}
            </Text>
          </div>
          <Text as="p" variant="supporting">
            {invited ? (
              t("invitedBy", { name: assignment.managerName })
            ) : (
              <Link href={`mailto:${assignment.managerEmail}`}>
                {t("contactManager", { name: assignment.managerName })}
              </Link>
            )}
          </Text>
          {invited && (
            <>
              <p className={styles.responseDate}>
                {assignment.dueDate
                  ? t("dueOn", { date: format.calendarDate(assignment.dueDate) })
                  : t("noDue")}
              </p>
              <p>{t("invitationTask")}</p>
            </>
          )}
          {expired && <p>{t("expired")}</p>}
          {ended && <p>{t("ended")}</p>}
          {assignment.status === "conflict" && (
            <>
              <p>{t("paused")}</p>
              {assignment.conflict && (
                <DescriptionList>
                  <DescriptionListItem label={t("reportedConflict")}>
                    <Reading as="p">{assignment.conflict}</Reading>
                  </DescriptionListItem>
                </DescriptionList>
              )}
            </>
          )}
        </Stack>
        {work.busy && (
          <div role="status">
            <Text as="p" variant="supporting">
              {t("working")}
            </Text>
          </div>
        )}
        <ReviewerFeedback work={work} />
        <RetainedDraft work={work} heading={heading} noticeRef={retainedDraftRef} />
        {retainedReport}
        {invited && !work.needsAssignmentRead && (
          <ParticipationActions
            work={work}
            canDecline={work.canRespond("decline")}
            onDecline={onDecline}
            onConflict={onConflict}
          />
        )}
      </Stack>
    </Panel>
  );
};

const ParticipationActions = ({
  work,
  canDecline,
  onDecline,
  onConflict,
}: {
  work: ReviewerWork;
  canDecline: boolean;
  onDecline: () => void;
  onConflict: () => void;
}) => {
  const { t } = useTranslation("reviewer");
  return (
    <Stack gap={4}>
      <Divider spacing={4} />
      <Inline>
        <Button isDisabled={work.busy} onPress={() => void work.respond("accept", "")}>
          {t("accept")}
        </Button>
        {canDecline && (
          <Button variant="secondary" isDisabled={work.busy} onPress={onDecline}>
            {t("decline")}
          </Button>
        )}
        <Button variant="quiet" isDisabled={work.busy} onPress={onConflict}>
          {t("conflict")}
        </Button>
      </Inline>
    </Stack>
  );
};
