import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useLocaleSettings } from "@merit/i18n";
import { decodeMoney } from "@merit/money";
import type { ReviewerPage } from "@merit/reviews/api";
import { Attribution } from "@merit/ui/attribution";
import { Button } from "@merit/ui/button";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Disclosure } from "@merit/ui/disclosure";
import { Icon } from "@merit/ui/icon";
import { Reading, Stack } from "@merit/ui/layout";
import { Link } from "@merit/ui/link";
import { MetaItem } from "@merit/ui/meta-item";
import { Notice } from "@merit/ui/notice";
import { WorkPane } from "@merit/ui/reference-workspace";
import { Text } from "@merit/ui/text";
import { Timeline, TimelineEntry } from "@merit/ui/timeline";
import { CalendarDate } from "@merit/ui/timestamp";
import { useEventToast } from "@merit/ui/toast";
import { Toggletip } from "@merit/ui/toggletip";
import { Tooltip } from "@merit/ui/tooltip";
import { VisuallyHidden } from "@merit/ui/visually-hidden";

import { AssessmentOutcome } from "../reviews/reading/assessment-outcome";
import { ReviewerDraftForm, RetainedDraft } from "./reviewer-draft-form";
import { ReviewerFeedback, type ReviewerWork } from "./reviewer-feedback";
import { ReviewerSubmitActions } from "./reviewer-submit-actions";

/** The reviewer's own work: writing, amending, and reading what they submitted. */
export const ReviewerAssessment = ({
  work,
  children,
}: {
  work: ReviewerWork;
  children?: ReactNode;
}) => {
  const { t } = useTranslation("reviewer");
  const { page } = work;
  const writingHelp = page.assessment ? "amendmentHelp" : "privacy";
  const writing = work.canWrite && Boolean(work.draft) && (!page.assessment || work.amending);
  const form = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEventToast(work.submittedVersion, {
    tone: "success",
    message: t(work.submittedVersion > 1 ? "amended" : "submitted"),
  });
  const [attempt, setAttempt] = useState(0);

  // Once feedback has rendered, move to the first field that prevents submission.
  useEffect(() => {
    if (attempt) {
      form.current?.querySelector<HTMLElement>("[data-invalid-focus-target]")?.focus();
    }
  }, [attempt]);

  return (
    <WorkPane
      as="section"
      label={t("assessment")}
      title={t("assessment")}
      titleRef={heading}
      titleMeta={
        <AssessmentRequest
          assignment={page.assignment}
          note={writing ? t(writingHelp) : undefined}
        />
      }
      titleActions={
        work.canWrite && !writing && page.assessment && <AmendmentTrigger work={work} />
      }
      footer={
        writing && (
          <ReviewerSubmitActions work={work} onInvalid={() => setAttempt((value) => value + 1)} />
        )
      }
    >
      <div ref={form}>
        <Stack gap={5}>
          <WithdrawnNotice page={page} />
          {!writing && <ReviewerFeedback work={work} />}
          {writing ? <ReviewerDraftForm work={work} /> : <SubmittedAssessment work={work} />}
          <EarlierVersions page={page} />
          <RetainedDraft work={work} heading={heading} />
          {children}
        </Stack>
      </div>
    </WorkPane>
  );
};

/** Access that ends removes the material, so only withdrawal explains itself in this pane. */
const WithdrawnNotice = ({ page }: { page: ReviewerPage }) => {
  const { t } = useTranslation("reviewer");
  if (page.assignment.endedAt) {
    return <Notice tone="neutral">{t("roundEndedReadOnly")}</Notice>;
  }
  if (page.work.available || page.work.reason !== "application_withdrawn") {
    return null;
  }
  const { managerEmail, managerName } = page.assignment;
  return (
    <Notice
      tone="neutral"
      actions={
        <Link href={`mailto:${managerEmail}`}>{t("contactManager", { name: managerName })}</Link>
      }
    >
      {t("withdrawnReadOnly")}
    </Notice>
  );
};

/**
 * When the response is due beside the pane title, and on request who asked, followed by help text
 * about privacy or amendments. A review with no due date shows no date at all.
 */
const AssessmentRequest = ({
  assignment,
  note,
}: {
  assignment: ReviewerPage["assignment"];
  note?: string;
}) => {
  const { t } = useTranslation("reviewer");
  return (
    <>
      {assignment.dueDate && (
        <MetaItem icon="calendar">
          <VisuallyHidden>{t("due")} </VisuallyHidden>
          <CalendarDate value={assignment.dueDate} />
        </MetaItem>
      )}
      <Toggletip label={t("requestDetails")}>
        <Stack gap={1}>
          <span>{t("requestedBy", { name: assignment.managerName })}</span>
          {note && <span>{note}</span>}
        </Stack>
      </Toggletip>
    </>
  );
};

const AmendmentTrigger = ({ work }: { work: ReviewerWork }) => {
  const { t } = useTranslation("reviewer");
  const label = t(work.amendmentDraft ? "resumeAmendment" : "startAmendment");
  return (
    <Tooltip content={label}>
      <Button
        variant="quiet"
        iconOnly
        aria-label={label}
        data-draft={work.amendmentDraft || undefined}
        onPress={work.startAmendment}
      >
        <Icon name="edit" />
      </Button>
    </Tooltip>
  );
};

/** A judgment as the manager will read it: outcome, reasoning, then criterion notes. */
const JudgmentSummary = ({
  content,
  note,
}: {
  content: NonNullable<ReviewerPage["assessment"]>["versions"][number]["content"];
  note?: string;
}) => {
  const { t } = useTranslation("reviewer");
  const amount = content.amount === null ? null : decodeMoney(content.amount);
  const observations = content.observations.filter((observation) => observation.text.trim());
  return (
    <Stack gap={3}>
      <AssessmentOutcome position={content.position} amount={amount} />
      <Reading as="p">{content.reasoning}</Reading>
      {(observations.length > 0 || note) && (
        <DescriptionList>
          {observations.map((observation, index) => (
            <DescriptionListItem key={index} label={observation.criterion}>
              <Reading as="p">{observation.text}</Reading>
            </DescriptionListItem>
          ))}
          {note && (
            <DescriptionListItem label={t("amendmentNote")}>
              <Reading as="p">{note}</Reading>
            </DescriptionListItem>
          )}
        </DescriptionList>
      )}
    </Stack>
  );
};

const useRecordedAt = () => {
  const { formatLocale } = useLocaleSettings();
  return (value: string) =>
    new Date(value).toLocaleString(formatLocale, {
      day: "numeric",
      month: "long",
      year: "numeric",
    });
};

const SubmittedAssessment = ({ work }: { work: ReviewerWork }) => {
  const { t } = useTranslation("reviewer");
  const recordedAt = useRecordedAt();
  const latest = work.page.assessment?.versions.at(-1);
  if (!latest) {
    return null;
  }
  const name = latest.recorder?.name ?? work.page.assignment.reviewer;
  return (
    <>
      <JudgmentSummary content={latest.content} />
      <Text as="p" variant="supporting">
        {latest.recorder
          ? t("submittedOn", { name, date: recordedAt(latest.recorder.recordedAt) })
          : t("submittedBy", { name })}
      </Text>
    </>
  );
};

const EarlierVersions = ({ page }: { page: ReviewerPage }) => {
  const { t } = useTranslation("reviewer");
  const earlier = page.assessment?.versions.slice(0, -1) ?? [];
  if (!earlier.length) {
    return null;
  }
  return (
    <Disclosure title={t("history")} count={earlier.length}>
      <Timeline label={t("history")}>
        {earlier.map((version, index) => (
          <TimelineEntry
            key={index}
            title={t("version", { version: index + 1 })}
            attribution={
              version.recorder && (
                <Attribution
                  actor={version.recorder.name}
                  recordedAt={version.recorder.recordedAt}
                />
              )
            }
          >
            <JudgmentSummary content={version.content} note={version.note} />
          </TimelineEntry>
        ))}
      </Timeline>
    </Disclosure>
  );
};
