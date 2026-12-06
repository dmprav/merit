import { useTranslation } from "react-i18next";

import { SnapshotPdfList } from "@merit/applications-web/intake";
import { Stack, Reading } from "@merit/ui/layout";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";

import type { compareSubmissionAnswers, HistorySnapshot } from "./application-history-model";
import styles from "./application-history.module.css";

export const AnswerEntry = ({
  answer,
  fromLabel,
  toLabel,
}: {
  answer: ReturnType<typeof compareSubmissionAnswers>[number];
  fromLabel: string;
  toLabel: string;
}) => {
  const { t } = useTranslation("fundingRounds");
  return (
    <ComparisonEntry
      label={answer.after?.question || answer.before?.question || t("history.untitledSection")}
      beforeHeading={answer.before?.question}
      afterHeading={answer.after?.question}
      before={answer.before?.response ?? null}
      after={answer.after?.response ?? null}
      presence={
        answer.status === "added" || answer.status === "removed" ? answer.status : undefined
      }
      fromLabel={fromLabel}
      toLabel={toLabel}
    />
  );
};

type SnapshotPdfs = NonNullable<NonNullable<HistorySnapshot["submission"]>["pdfs"]>;

export const PdfComparisonEntry = ({
  before,
  after,
  fromLabel,
  toLabel,
}: {
  before: SnapshotPdfs;
  after: SnapshotPdfs;
  fromLabel: string;
  toLabel: string;
}) => {
  const { t } = useTranslation("fundingRounds");
  return (
    <li className={styles.entry}>
      <SectionHeader
        level={3}
        title={t("workspace.submittedPdfs")}
        aside={<Text variant="caption">{t("history.changed")}</Text>}
      />
      <div className={styles.comparison}>
        {[
          { label: fromLabel, pdfs: before },
          { label: toLabel, pdfs: after },
        ].map(({ label, pdfs }) => (
          <Stack key={label} gap={3}>
            <Text variant="caption">{label}</Text>
            {pdfs.length ? <SnapshotPdfList pdfs={pdfs} /> : <p>{t("history.notPresent")}</p>}
          </Stack>
        ))}
      </div>
    </li>
  );
};

export const ComparisonEntry = ({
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
    <li className={styles.entry}>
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
    </li>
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
  <div>
    <Text variant="caption">{label}</Text>
    {showHeading && heading && (
      <Text as="p" variant="emphasis">
        {heading}
      </Text>
    )}
    <Reading as="p">{value}</Reading>
  </div>
);
