import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useFormat } from "@merit/i18n/format";
import type { ReviewState } from "@merit/reviews/domain";
import { Button } from "@merit/ui/button";
import { Icon } from "@merit/ui/icon";
import { Stack } from "@merit/ui/layout";
import { PersonIdentity } from "@merit/ui/person-identity";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";

import type { ReviewApplication, ReviewRound } from "../../../contracts/reviews";
import styles from "../review-work.module.css";
import { RecordedAssessment } from "./recorded-assessment";

/** What an assessment is read against: the application, its round and the version opener. */
type EntryContext = {
  application: ReviewApplication;
  round: ReviewRound;
  onInspectVersion?: (version: ReviewApplication["version"]) => void;
};

/** One reviewer's recorded assessment with the actions that open its details and history. */
export const AssessmentEntry = ({
  assessment,
  application,
  round,
  assessmentActions,
  onInspectVersion,
  detailed,
  showHistory,
  nameAs,
  onDetails,
  onHistory,
  onInspectCriteria,
}: EntryContext & {
  assessmentActions?: (assessment: ReviewState["assessments"][number]) => ReactNode;
  assessment: ReviewState["assessments"][number];
  /** An h3 below the inspected view's title, or the level that follows the section holding it. */
  nameAs: "h3" | "outline";
  detailed: boolean;
  showHistory: boolean;
  onDetails: () => void;
  onHistory: () => void;
  onInspectCriteria: (version: ReviewState["assessments"][number]["versions"][number]) => void;
}) => {
  const { t } = useTranslation("reviews");
  const criteria = round.criteria;
  const latest = assessment.versions.at(-1);
  if (!latest) {
    return null;
  }
  return (
    <article aria-label={t("by", { name: assessment.reviewer })}>
      <div>
        <div className={styles.assessmentHeader}>
          <span className={styles.assessmentAuthor}>
            <PersonIdentity name={assessment.reviewer} nameAs={nameAs} />
            {!detailed && !showHistory && (
              <Text variant="caption">
                {latest.content.date ? (
                  <AssessmentDate date={latest.content.date} />
                ) : (
                  t("dateUnknown")
                )}
              </Text>
            )}
          </span>
          {assessmentActions?.(assessment)}
        </div>
        <Stack gap={3}>
          {showHistory ? (
            <AssessmentHistory
              assessment={assessment}
              application={application}
              round={round}
              onInspectVersion={onInspectVersion}
              onInspectCriteria={onInspectCriteria}
            />
          ) : (
            <RecordedAssessment
              version={latest}
              applicationVersion={application.version}
              criteriaVersion={round.criteriaVersion}
              criteria={criteria}
              detailed={detailed}
              onInspectVersion={onInspectVersion}
              onInspectCriteria={() => onInspectCriteria(latest)}
              criteriaAction={`${assessment.id}:criteria`}
            />
          )}
          {!detailed && (
            <Button
              variant="quiet"
              alignment="start"
              data-review-action={`${assessment.id}:details`}
              onPress={onDetails}
            >
              {t("inspectBasis")}
              <Icon name="right" />
            </Button>
          )}
          {!showHistory && (assessment.previousId || assessment.versions.length > 1) && (
            <Button
              variant="quiet"
              alignment="start"
              data-review-action={`${assessment.id}:history`}
              onPress={onHistory}
            >
              {t("assessmentHistory")}
              <Icon name="right" />
            </Button>
          )}
        </Stack>
      </div>
    </article>
  );
};

const AssessmentHistory = ({
  assessment,
  application,
  round,
  onInspectVersion,
  onInspectCriteria,
}: EntryContext & {
  assessment: ReviewState["assessments"][number];
  onInspectCriteria: (version: ReviewState["assessments"][number]["versions"][number]) => void;
}) => {
  const { t } = useTranslation("reviews");
  const state = application.reviews;
  const criteria = round.criteria;
  return (
    <div className={styles.history}>
      <Stack gap={4} divided="between">
        {state.assessments
          .filter((item) => item.contactId === assessment.contactId)
          .flatMap((item) =>
            (item.id === assessment.id ? item.versions.slice(0, -1) : item.versions).map(
              (version, index) => (
                <section key={`${item.id}/${index}`}>
                  <div className={styles.card}>
                    <SectionHeader level={3} title={t("editCount", { version: index + 1 })} />
                    <RecordedAssessment
                      version={version}
                      detailed
                      applicationVersion={application.version}
                      criteriaVersion={round.criteriaVersion}
                      criteria={criteria}
                      onInspectVersion={onInspectVersion}
                      onInspectCriteria={() => onInspectCriteria(version)}
                      criteriaAction={`${item.id}:${index}:criteria`}
                    />
                  </div>
                </section>
              ),
            ),
          )}
      </Stack>
    </div>
  );
};

const AssessmentDate = ({ date }: { date: string }) => {
  const { calendarDate } = useFormat();
  return calendarDate(date);
};
