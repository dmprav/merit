import { useTranslation } from "react-i18next";

import { SnapshotPdfList, SubmissionAnswers } from "@merit/applications-web/intake";
import { useFormat } from "@merit/i18n/format";
import { Attribution } from "@merit/ui/attribution";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Divider } from "@merit/ui/divider";
import { Stack, Reading } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { SectionHeader } from "@merit/ui/section-header";
import { Tabs } from "@merit/ui/tabs";
import { Text } from "@merit/ui/text";
import { CalendarDate } from "@merit/ui/timestamp";

import { AnswerEntry, ComparisonEntry, PdfComparisonEntry } from "./application-comparison-entries";
import {
  compareSubmissionAnswers,
  submissionAnswersReordered,
  type HistorySnapshot,
} from "./application-history-model";
import styles from "./application-history.module.css";

type SnapshotComparisonProps = {
  before: HistorySnapshot;
  after: HistorySnapshot;
  labels: { fromLabel: string; toLabel: string };
  includeRecord?: boolean;
};

export const SnapshotComparison = (props: SnapshotComparisonProps) => {
  const { t } = useTranslation(["fundingRounds", "common"]);
  return (
    <Tabs
      label={t("history.display")}
      defaultSelectedKey="changes"
      scrollBackwardLabel={t("common:scrollTabsBackward")}
      scrollForwardLabel={t("common:scrollTabsForward")}
      items={[
        {
          id: "changes",
          label: t("history.changes"),
          content: <SnapshotChanges {...props} />,
        },
        {
          id: "full",
          label: t("history.fullRecord"),
          content: (
            <div className={styles.snapshots}>
              <HistoricalApplication value={props.before} label={props.labels.fromLabel} />
              <HistoricalApplication value={props.after} label={props.labels.toLabel} />
            </div>
          ),
        },
      ]}
    />
  );
};

const snapshotDifferences = (
  {
    before,
    after,
    includeRecord,
  }: Pick<SnapshotComparisonProps, "before" | "after" | "includeRecord">,
  format: ReturnType<typeof useFormat>,
) => {
  const answers =
    before.submission && after.submission
      ? compareSubmissionAnswers(before.submission.answers, after.submission.answers)
      : [];
  const previousPdfs = before.submission?.pdfs ?? [];
  const currentPdfs = after.submission?.pdfs ?? [];
  return {
    previous: snapshotFacts(before, format),
    current: snapshotFacts(after, format),
    fields: [
      "titleField",
      "applicant",
      "requested",
      "contact",
      "contactEmail",
      "projectPeriod",
      "submittedOn",
      ...(includeRecord ? (["summary", "summaryAuthor", "intakeStatus"] as const) : []),
    ] as const,
    changedAnswers: answers.filter((answer) => answer.status !== "unchanged"),
    reordered:
      before.submission &&
      after.submission &&
      submissionAnswersReordered(before.submission.answers, after.submission.answers),
    pdfsChanged:
      previousPdfs.length !== currentPdfs.length ||
      previousPdfs.some((pdf, index) => pdf.id !== currentPdfs[index]?.id),
    previousPdfs,
    currentPdfs,
  };
};

const SnapshotChanges = ({
  before,
  after,
  labels,
  includeRecord = false,
}: SnapshotComparisonProps) => {
  const { t } = useTranslation("fundingRounds");
  const format = useFormat();
  const {
    previous,
    current,
    fields,
    changedAnswers,
    reordered,
    pdfsChanged,
    previousPdfs,
    currentPdfs,
  } = snapshotDifferences({ before, after, includeRecord }, format);

  const shown = (facts: typeof current, field: (typeof fields)[number]) =>
    field === "intakeStatus" && facts[field]
      ? t(facts[field] === "ready" ? "intake.ready" : "intake.preparing")
      : facts[field];

  const changedFields = fields.filter((field) => previous[field] !== current[field]);
  const entryCount = changedFields.length + changedAnswers.length + (pdfsChanged ? 1 : 0);
  const hasChanges =
    pdfsChanged || reordered || changedFields.length > 0 || changedAnswers.length > 0;

  return (
    <Stack gap={5}>
      {!hasChanges && before.submission && after.submission && (
        <Text as="p" variant="missing">
          {t("history.noChanges")}
        </Text>
      )}
      {reordered && <Notice tone="neutral">{t("history.reordered")}</Notice>}
      {entryCount > 0 && (
        <Stack as="ul" gap={3} divided="between">
          {changedFields.map((field) => (
            <ComparisonEntry
              key={field}
              label={t(`history.${field}`)}
              before={shown(previous, field)}
              after={shown(current, field)}
              {...labels}
            />
          ))}
          {pdfsChanged && (
            <PdfComparisonEntry before={previousPdfs} after={currentPdfs} {...labels} />
          )}
          {changedAnswers.map((answer, index) => (
            <AnswerEntry key={index} answer={answer} {...labels} />
          ))}
        </Stack>
      )}
      {(!before.submission || !after.submission) && (
        <Notice tone="neutral">{t("history.noSubmission")}</Notice>
      )}
    </Stack>
  );
};

const snapshotFacts = (
  snapshot: HistorySnapshot,
  { money, calendarDate, timestamp }: ReturnType<typeof useFormat>,
) => ({
  titleField: snapshot.title,
  summary: snapshot.summary ?? null,
  summaryAuthor: snapshot.summaryAuthor
    ? `${snapshot.summaryAuthor.name}, ${timestamp(snapshot.summaryAuthor.recordedAt)}`
    : null,
  intakeStatus: snapshot.intakeStatus ?? null,
  applicant: snapshot.submission?.organization ?? null,
  requested: snapshot.requested === null ? null : money(snapshot.requested),
  contact: snapshot.submission?.contact ?? null,
  contactEmail: snapshot.submission?.contactEmail ?? null,
  projectPeriod: snapshot.submission?.projectPeriod ?? null,
  submittedOn: snapshot.submission?.submittedOn
    ? calendarDate(snapshot.submission.submittedOn)
    : null,
});

export const HistoricalApplication = ({
  value,
  label,
}: {
  value: HistorySnapshot;
  label: string;
}) => {
  const { t } = useTranslation("fundingRounds");
  const { money } = useFormat();

  return (
    <section aria-label={label} className={styles.snapshot}>
      <SectionHeader level={3} title={label} />
      <Text as="p" variant="emphasis">
        {value.title}
      </Text>
      <DescriptionList layout="rows">
        <DescriptionListItem label={t("history.intakeStatus")}>
          {value.intakeStatus
            ? t(value.intakeStatus === "ready" ? "intake.ready" : "intake.preparing")
            : t("history.unknown")}
        </DescriptionListItem>
        <DescriptionListItem label={t("intake.applicant")}>
          {value.submission?.organization ?? t("intake.notKnown")}
        </DescriptionListItem>
        <DescriptionListItem label={t("intake.requested")}>
          {value.requested ? money(value.requested) : t("intake.notKnown")}
        </DescriptionListItem>
        {value.submission?.submittedOn && (
          <DescriptionListItem label={t("history.submittedOn")}>
            <CalendarDate value={value.submission.submittedOn} />
          </DescriptionListItem>
        )}
        {value.submission?.projectPeriod && (
          <DescriptionListItem label={t("evidence.projectPeriod")}>
            {value.submission.projectPeriod}
          </DescriptionListItem>
        )}
        {value.submission?.contact && (
          <DescriptionListItem label={t("intake.contact")}>
            {value.submission.contact}
          </DescriptionListItem>
        )}
        {value.submission?.contactEmail && (
          <DescriptionListItem label={t("history.contactEmail")}>
            {value.submission.contactEmail}
          </DescriptionListItem>
        )}
      </DescriptionList>
      {Boolean(value.submission?.pdfs?.length) && (
        <section aria-label={t("workspace.submittedPdfs")}>
          <SectionHeader level={4} title={t("workspace.submittedPdfs")} />
          <SnapshotPdfList pdfs={value.submission?.pdfs ?? []} />
        </section>
      )}
      <HistoricalSummary value={value} />
      <div className={styles.answers}>
        {value.submission ? (
          <SubmissionAnswers answers={value.submission.answers} headingLevel={4} />
        ) : (
          <p>{t("history.noSubmission")}</p>
        )}
      </div>
    </section>
  );
};

const HistoricalSummary = ({ value }: { value: HistorySnapshot }) => {
  const { t } = useTranslation("fundingRounds");
  return value.summaryAuthor || value.summary ? (
    <Stack as="section" gap={4}>
      <Divider spacing={4} />
      <DescriptionList>
        <DescriptionListItem label={t("history.summary")}>
          <Stack gap={2}>
            <Attribution
              actor={value.summaryAuthor?.name ?? null}
              recordedAt={value.summaryAuthor?.recordedAt}
            />
            <Reading as="p">{value.summary}</Reading>
          </Stack>
        </DescriptionListItem>
      </DescriptionList>
    </Stack>
  ) : null;
};
