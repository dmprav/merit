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

const SnapshotChanges = ({
  before,
  after,
  labels,
  includeRecord = false,
}: SnapshotComparisonProps) => {
  const { t } = useTranslation("fundingRounds");
  const format = useFormat();
  const previous = snapshotFacts(before, format);
  const current = snapshotFacts(after, format);
  const fields = [
    "titleField",
    "applicant",
    "requested",
    "contact",
    "contactEmail",
    "projectPeriod",
    "submittedOn",
    ...(includeRecord ? (["summary", "summaryAuthor", "intakeStatus"] as const) : []),
  ] as const;
  const answers =
    before.submission && after.submission
      ? compareSubmissionAnswers(before.submission.answers, after.submission.answers)
      : [];
  const reordered =
    before.submission &&
    after.submission &&
    submissionAnswersReordered(before.submission.answers, after.submission.answers);
  const previousPdfs = before.submission?.pdfs ?? [];
  const currentPdfs = after.submission?.pdfs ?? [];
  const pdfsChanged =
    previousPdfs.length !== currentPdfs.length ||
    previousPdfs.some((pdf, index) => pdf.id !== currentPdfs[index]?.id);
  const hasChanges =
    pdfsChanged ||
    reordered ||
    fields.some((field) => previous[field] !== current[field]) ||
    answers.some((answer) => answer.status !== "unchanged");

  return (
    <div className={styles.changes}>
      {!hasChanges && before.submission && after.submission && (
        <Text as="p" variant="missing">
          {t("history.noChanges")}
        </Text>
      )}
      {reordered && <Notice tone="neutral">{t("history.reordered")}</Notice>}
      {fields
        .filter((field) => previous[field] !== current[field])
        .map((field) => (
          <ComparisonSection
            key={field}
            label={t(`history.${field}`)}
            before={
              field === "intakeStatus" && previous[field]
                ? t(previous[field] === "ready" ? "intake.ready" : "intake.preparing")
                : previous[field]
            }
            after={
              field === "intakeStatus" && current[field]
                ? t(current[field] === "ready" ? "intake.ready" : "intake.preparing")
                : current[field]
            }
            {...labels}
          />
        ))}
      {pdfsChanged && (
        <section className={styles.section}>
          <SectionHeader
            level={3}
            title={t("workspace.submittedPdfs")}
            aside={<Text variant="caption">{t("history.changed")}</Text>}
          />
          <div className={styles.comparison}>
            {[
              { label: labels.fromLabel, pdfs: previousPdfs },
              { label: labels.toLabel, pdfs: currentPdfs },
            ].map(({ label, pdfs }) => (
              <Stack key={label} gap={3}>
                <Divider />
                <Text variant="caption">{label}</Text>
                {pdfs.length ? <SnapshotPdfList pdfs={pdfs} /> : <p>{t("history.notPresent")}</p>}
              </Stack>
            ))}
          </div>
        </section>
      )}
      <SubmissionComparison before={before.submission} after={after.submission} labels={labels} />
    </div>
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

const SubmissionComparison = ({
  before,
  after,
  labels,
}: {
  before: HistorySnapshot["submission"];
  after: HistorySnapshot["submission"];
  labels: { fromLabel: string; toLabel: string };
}) => {
  const { t } = useTranslation("fundingRounds");
  if (!before || !after) {
    return <Notice tone="neutral">{t("history.noSubmission")}</Notice>;
  }

  return (
    <>
      {compareSubmissionAnswers(before.answers, after.answers)
        .filter((answer) => answer.status !== "unchanged")
        .map((answer, index) => (
          <ComparisonSection
            key={index}
            label={
              answer.after?.question || answer.before?.question || t("history.untitledSection")
            }
            beforeHeading={answer.before?.question}
            afterHeading={answer.after?.question}
            before={answer.before?.response ?? null}
            after={answer.after?.response ?? null}
            presence={
              answer.status === "added" || answer.status === "removed" ? answer.status : undefined
            }
            {...labels}
          />
        ))}
    </>
  );
};

const ComparisonSection = ({
  label,
  before,
  after,
  fromLabel,
  toLabel,
  presence,
  beforeHeading,
  afterHeading,
}: {
  label: string;
  before: string | null;
  after: string | null;
  fromLabel: string;
  toLabel: string;
  presence?: "added" | "removed";
  beforeHeading?: string;
  afterHeading?: string;
}) => {
  const { t } = useTranslation("fundingRounds");
  const renamed = beforeHeading !== afterHeading;
  const presenceLabels = {
    added: "history.added",
    removed: "history.removed",
    changed: "history.changed",
  } as const;
  const statusLabel = presenceLabels[presence ?? "changed"];
  const missingLabels = {
    added: "history.notPresent",
    removed: "history.notPresent",
  } as const;
  const missingLabel = presence ? missingLabels[presence] : "history.unknown";
  const beforeValue = before ?? t(missingLabel);
  const afterValue = after ?? t(missingLabel);

  return (
    <section className={styles.section}>
      <SectionHeader
        level={3}
        title={label}
        aside={<Text variant="caption">{t(statusLabel)}</Text>}
      />
      <div className={styles.comparison}>
        <ComparedValue
          label={fromLabel}
          heading={beforeHeading}
          showHeading={renamed}
          value={beforeValue}
        />
        <ComparedValue
          label={toLabel}
          heading={afterHeading}
          showHeading={renamed}
          value={afterValue}
        />
      </div>
    </section>
  );
};

const ComparedValue = ({
  label,
  heading,
  showHeading,
  value,
}: {
  label: string;
  heading?: string;
  showHeading: boolean;
  value: string;
}) => (
  <Stack gap={3}>
    <Divider />
    <div>
      <Text variant="caption">{label}</Text>
      {showHeading && heading && (
        <Reading as="p">
          <strong>{heading}</strong>
        </Reading>
      )}
      <Reading as="p">{value}</Reading>
    </div>
  </Stack>
);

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
