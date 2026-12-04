import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";

import { useFormat } from "@merit/i18n/format";
import { currentReviewEntries, type ReviewState } from "@merit/reviews/domain";
import { Button } from "@merit/ui/button";
import { Count } from "@merit/ui/count";
import { Icon } from "@merit/ui/icon";
import { Stack } from "@merit/ui/layout";
import { PersonIdentity } from "@merit/ui/person-identity";
import { SectionHeader } from "@merit/ui/section-header";
import { Text } from "@merit/ui/text";

import type { ReviewApplication, ReviewRound } from "../../../contracts/reviews";
import styles from "../review-work.module.css";
import { AssessmentCriteria, RecordedAssessment } from "./recorded-assessment";
import { ReviewRequestHistory, PendingRequests } from "./review-request-reading";
import type { ReviewReading, ReviewInspection } from "./use-review-reading";

type ReviewContentProps = {
  application: ReviewApplication;
  round: ReviewRound;
  title?: string;
  headerActions?: ReactNode;
  assessmentActions?: (assessment: ReviewState["assessments"][number]) => ReactNode;
  requestActions?: (request: ReviewState["requests"][number]) => ReactNode;
  reading: ReviewReading;
  onInspectVersion?: (version: ReviewApplication["version"]) => void;
};

export const ReviewContent = ({
  application,
  round,
  title,
  headerActions,
  assessmentActions,
  requestActions,
  reading,
  onInspectVersion,
}: ReviewContentProps) => {
  const { t } = useTranslation("reviews");
  const { inspection, previous, root, heading, inspect, back } = reading;
  const focusedId = inspection && "id" in inspection ? inspection.id : undefined;
  const state = application.reviews;
  const { latest, pending } = reviewEntries(state, focusedId);

  return (
    <section ref={root} aria-label={title ?? t("title")} className={styles.reviews}>
      <ReviewReadingHeader
        title={title}
        inspection={inspection}
        previous={previous}
        heading={heading}
        back={back}
        count={latest.length}
        actions={headerActions}
      />
      {inspection?.kind === "requests" ? (
        <ReviewRequestHistory requests={state.requests} />
      ) : inspection?.kind === "criteria" ? (
        <>
          {latest[0] && <PersonIdentity name={latest[0].reviewer} nameAs="h3" />}
          <AssessmentCriteria
            version={inspection.version}
            criteria={round.criteria}
            criteriaVersion={round.criteriaVersion}
          />
        </>
      ) : (
        <AssessmentList
          application={application}
          round={round}
          entries={{ latest, pending }}
          focusedId={focusedId}
          inspection={inspection}
          inspect={inspect}
          assessmentActions={assessmentActions}
          requestActions={requestActions}
          onInspectVersion={onInspectVersion}
        />
      )}
    </section>
  );
};

const AssessmentList = ({
  application,
  round,
  entries: { latest, pending },
  focusedId,
  inspection,
  inspect,
  assessmentActions,
  requestActions,
  onInspectVersion,
}: Pick<
  ReviewContentProps,
  "application" | "round" | "assessmentActions" | "requestActions" | "onInspectVersion"
> & {
  entries: ReturnType<typeof reviewEntries>;
  focusedId?: string;
  inspection: ReviewInspection | null;
  inspect: (inspection: ReviewInspection) => void;
}) => {
  const { t } = useTranslation("reviews");
  const state = application.reviews;
  return (
    <>
      {focusedId && !latest.length && !pending.length && <p>{t("selectedUnavailable")}</p>}
      {!focusedId && !state.assessments.length && !state.requests.length && <p>{t("noReviews")}</p>}
      {latest.length > 0 && (
        <Stack gap={5} divided="between">
          {latest.map((assessment) => (
            <AssessmentEntry
              key={assessment.id}
              assessment={assessment}
              application={application}
              round={round}
              assessmentActions={assessmentActions}
              detailed={Boolean(inspection)}
              showHistory={inspection?.kind === "history"}
              onDetails={() => inspect({ kind: "assessment", id: assessment.id })}
              onHistory={() => inspect({ kind: "history", id: assessment.id })}
              onInspectCriteria={(version) =>
                inspect({ kind: "criteria", id: assessment.id, version })
              }
              onInspectVersion={onInspectVersion}
            />
          ))}
        </Stack>
      )}
      {pending.length > 0 && (
        <PendingRequests
          pending={pending}
          focusedId={focusedId}
          application={application}
          round={round}
          requestActions={requestActions}
        />
      )}
      {!focusedId && state.requests.length > 0 && (
        <Button
          variant="quiet"
          alignment="start"
          data-review-action="requests"
          onPress={() => inspect({ kind: "requests" })}
        >
          {t("requestHistory")} <Count>{state.requests.length}</Count>
        </Button>
      )}
    </>
  );
};

const ReviewReadingHeader = ({
  title,
  inspection,
  previous,
  heading,
  back,
  count,
  actions,
}: {
  title?: string;
  inspection: ReviewInspection | null;
  previous: ReviewInspection | null;
  heading: Ref<HTMLHeadingElement>;
  back: () => void;
  count: number;
  actions?: ReactNode;
}) => {
  const { t } = useTranslation("reviews");
  if (inspection) {
    return (
      <>
        <Button variant="quiet" alignment="start" onPress={back}>
          <Icon name="left" />
          {t(inspectionReturnLabel(previous))}
        </Button>
        <SectionHeader headingRef={heading} title={t(inspectionTitle(inspection))} />
      </>
    );
  }
  return (
    <div className={styles.reviewHeader}>
      <SectionHeader
        headingRef={heading}
        title={title ?? t("title")}
        count={count || undefined}
        aside={actions}
      />
    </div>
  );
};

const inspectionReturnLabel = (previous: ReviewInspection | null) => {
  if (previous?.kind === "history") {
    return "backHistory";
  }
  return previous?.kind === "assessment" || previous?.kind === "review"
    ? "backAssessment"
    : "backReviews";
};

const inspectionTitle = (inspection: ReviewInspection) =>
  (
    {
      review: "assessmentTitle",
      requests: "requestHistory",
      criteria: "originalCriteria",
      history: "assessmentHistory",
      assessment: "inspectBasis",
    } as const
  )[inspection.kind];

const reviewEntries = (state: ReviewState, focusedId: string | undefined) => {
  const entries = currentReviewEntries(state);
  if (!focusedId) {
    return entries;
  }
  return {
    latest: entries.latest.filter((assessment) => assessment.id === focusedId),
    pending: entries.pending.filter((request) => request.id === focusedId),
  };
};

const AssessmentEntry = ({
  assessment,
  application,
  round,
  assessmentActions,
  onInspectVersion,
  detailed,
  showHistory,
  onDetails,
  onHistory,
  onInspectCriteria,
}: Pick<ReviewContentProps, "application" | "round" | "assessmentActions" | "onInspectVersion"> & {
  assessment: ReviewState["assessments"][number];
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
            <PersonIdentity name={assessment.reviewer} nameAs="h3" />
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
}: Pick<ReviewContentProps, "application" | "round" | "onInspectVersion"> & {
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
