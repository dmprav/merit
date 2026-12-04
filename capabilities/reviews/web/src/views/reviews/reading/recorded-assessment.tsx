import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import { useLocaleSettings } from "@merit/i18n";
import { decodeMoney } from "@merit/money";
import {
  type ReviewBasis,
  compareCriteriaContent,
  compareReviewBasis,
  type ReviewState,
} from "@merit/reviews/domain";
import { ActionProvenance } from "@merit/ui/action-provenance";
import { Button } from "@merit/ui/button";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { Icon } from "@merit/ui/icon";
import { Reading } from "@merit/ui/layout";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";
import { CalendarDate } from "@merit/ui/timestamp";

import type { ReviewApplication, ReviewRound } from "../../../contracts/reviews";
import styles from "../review-work.module.css";
import { AssessmentOutcome } from "./assessment-outcome";
import { ReviewBasisNotice } from "./review-basis-notice";

export const RecordedAssessment = ({
  version,
  applicationVersion,
  criteria,
  criteriaVersion,
  onInspectVersion,
  onInspectCriteria,
  criteriaAction,
  detailed = false,
}: {
  detailed?: boolean;
  onInspectCriteria?: () => void;
  criteriaAction?: string;
  version: ReviewState["assessments"][number]["versions"][number];
  applicationVersion: NonNullable<ReviewBasis["applicationVersion"]>;
  criteriaVersion: NonNullable<ReviewBasis["criteriaVersion"]>;
  criteria: NonNullable<ReviewRound["criteria"]>;
  onInspectVersion?: (version: ReviewApplication["version"]) => void;
}) => {
  const { content } = version;
  const amount = content.amount === null ? null : decodeMoney(content.amount);

  return (
    <>
      <AssessmentOutcome position={content.position} amount={amount} />
      <AssessmentBasisNotice
        version={version}
        applicationVersion={applicationVersion}
        criteriaVersion={criteriaVersion}
        criteria={criteria}
        onInspectVersion={onInspectVersion}
      />
      {/* A summary reads at body size beside other work; details are for sustained reading. */}
      <Reading as="p" prose={detailed}>
        {content.reasoning}
      </Reading>
      {detailed &&
        content.observations
          .filter((observation) => observation.text.trim())
          .map((observation, index) => (
            <Reading key={index}>
              <strong>{observation.criterion}</strong>
              <p>{observation.text}</p>
            </Reading>
          ))}
      {detailed && (
        <AssessmentDetails
          version={version}
          onInspectCriteria={onInspectCriteria}
          criteriaAction={criteriaAction}
        />
      )}
    </>
  );
};

const AssessmentBasisNotice = ({
  version,
  applicationVersion,
  criteriaVersion,
  criteria,
  onInspectVersion,
}: ComponentProps<typeof RecordedAssessment>) => {
  const { t } = useTranslation("reviews");
  const { content } = version;
  const basis = compareReviewBasis(
    { ...content, criteria: version.criteria },
    { applicationVersion, criteriaVersion, criteria },
  );
  const inspectedVersion = content.applicationVersion;
  return (
    <ReviewBasisNotice
      basis={basis}
      criteriaChanged={t("criteriaChanged")}
      onCompare={
        onInspectVersion && inspectedVersion !== null
          ? () => onInspectVersion(inspectedVersion)
          : undefined
      }
    />
  );
};

const AssessmentDetails = ({
  version,
  onInspectCriteria,
  criteriaAction,
}: {
  criteriaAction?: string;
  version: ReviewState["assessments"][number]["versions"][number];
  onInspectCriteria?: () => void;
}) => {
  const { t } = useTranslation("reviews");
  const { formatLocale } = useLocaleSettings();
  const { content } = version;

  return (
    <section className={styles.reviewDetails} aria-label={t("inspectBasis")}>
      <DescriptionList layout="rows">
        <DescriptionListItem label={t("assessmentDate")}>
          {content.date ? <CalendarDate value={content.date} /> : t("unknown")}
        </DescriptionListItem>
        <DescriptionListItem label={t("recordedByLabel")}>
          {version.recorder?.name ?? t("unknown")}
        </DescriptionListItem>
        {version.recorder && (
          <>
            <DescriptionListItem label={t("recordedAtLabel")}>
              <time dateTime={version.recorder.recordedAt}>
                {new Date(version.recorder.recordedAt).toLocaleString(formatLocale, {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: "UTC",
                })}{" "}
                UTC
              </time>
            </DescriptionListItem>
            <DescriptionListItem label={t("recordedThrough")}>
              <ActionProvenance value={version.recorder.provenance} detail />
            </DescriptionListItem>
          </>
        )}
        <DescriptionListItem label={t("submission")}>
          {content.applicationVersion === null
            ? t("unknown")
            : t("version", { version: content.applicationVersion })}
        </DescriptionListItem>
        <DescriptionListItem label={t("criteriaVersion")}>
          {content.criteriaVersion === null
            ? t("unknown")
            : t("version", { version: content.criteriaVersion })}
        </DescriptionListItem>
      </DescriptionList>
      {version.note && (
        <div>
          <strong>{t("note")}</strong>
          <Reading as="p">{version.note}</Reading>
        </div>
      )}
      <Button
        variant="quiet"
        alignment="start"
        data-review-action={criteriaAction}
        onPress={onInspectCriteria}
      >
        {t("criteriaUsed")} <Icon name="right" />
      </Button>
    </section>
  );
};

export const AssessmentCriteria = ({
  version,
  criteria,
  criteriaVersion,
}: {
  version: ReviewState["assessments"][number]["versions"][number];
  criteria: ReviewRound["criteria"];
  criteriaVersion: ReviewRound["criteriaVersion"];
}) => {
  const { t } = useTranslation("reviews");
  return (
    <div className={styles.reviewDetails}>
      <section aria-label={t("originalCriteria")} className={styles.detailCriteria}>
        <Text as="p" variant="supporting">
          {version.content.criteriaVersion === null
            ? t("criteriaBasisUnknown")
            : t("version", { version: version.content.criteriaVersion })}
        </Text>
        <CriteriaRecord criteria={version.criteria} />
      </section>
      {compareCriteriaContent(version.criteria, criteria) === "different" && (
        <section aria-label={t("latestCriteria")} className={styles.detailCriteria}>
          <div>
            <SectionHeader level={3} title={t("latestCriteria")} />
            <Text as="p" variant="supporting">
              {t("version", { version: criteriaVersion })}
            </Text>
          </div>
          <CriteriaRecord criteria={criteria} />
        </section>
      )}
    </div>
  );
};

const CriteriaRecord = ({
  criteria,
}: {
  criteria: ReviewState["assessments"][number]["versions"][number]["criteria"];
}) => {
  const { t } = useTranslation("reviews");
  return criteria === null ? (
    <Text as="p" variant="missing">
      {t("unknown")}
    </Text>
  ) : (
    <dl>
      {criteria.map((item, index) => (
        <div key={index}>
          <dt>
            <Text variant="emphasis">{item.title}</Text>
          </dt>
          {item.description && (
            <Text as="dd" variant="supporting">
              {item.description}
            </Text>
          )}
        </div>
      ))}
    </dl>
  );
};
