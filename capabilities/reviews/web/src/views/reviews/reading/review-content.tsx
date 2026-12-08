import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";

import { currentReviewEntries, type ReviewState } from "@merit/reviews/domain";
import { Button } from "@merit/ui/button";
import { Count } from "@merit/ui/count";
import { Icon } from "@merit/ui/icon";
import { Stack } from "@merit/ui/layout";
import { PersonIdentity } from "@merit/ui/person-identity";
import { OutlineStep, Section, Sections } from "@merit/ui/sections";

import type { ReviewApplication, ReviewRound } from "../../../contracts/reviews";
import styles from "../review-work.module.css";
import { AssessmentEntry } from "./assessment-entry";
import { AssessmentCriteria } from "./recorded-assessment";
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
    // The overview's own Sections name its regions; an inspected view is one region by its title.
    <section
      ref={root}
      aria-label={inspection ? (title ?? t("title")) : undefined}
      className={styles.reviews}
    >
      {inspection ? (
        <>
          <ReviewReadingBack previous={previous} back={back} />
          <OutlineStep title={t(inspectionTitle(inspection))} headingRef={heading}>
            <InspectedView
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
          </OutlineStep>
        </>
      ) : (
        <AssessmentOverview
          application={application}
          round={round}
          title={title}
          heading={heading}
          headerActions={headerActions}
          entries={{ latest, pending }}
          inspect={inspect}
          assessmentActions={assessmentActions}
          requestActions={requestActions}
          onInspectVersion={onInspectVersion}
        />
      )}
    </section>
  );
};

type Entries = ReturnType<typeof reviewEntries>;

type EntriesProps = Pick<
  ReviewContentProps,
  "application" | "round" | "assessmentActions" | "requestActions" | "onInspectVersion"
> & {
  entries: Entries;
  inspect: (inspection: ReviewInspection) => void;
};

/** The recorded assessments, ruled apart; each reviewer's name sits one level below the heading above. */
const AssessmentEntries = ({
  application,
  round,
  latest,
  inspection,
  inspect,
  assessmentActions,
  onInspectVersion,
}: Pick<EntriesProps, "application" | "round" | "assessmentActions" | "onInspectVersion"> & {
  latest: Entries["latest"];
  inspection: ReviewInspection | null;
  inspect: EntriesProps["inspect"];
}) => (
  <Stack gap={3} divided="between">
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
        onInspectCriteria={(version) => inspect({ kind: "criteria", id: assessment.id, version })}
        onInspectVersion={onInspectVersion}
      />
    ))}
  </Stack>
);

/** An inspected request history, original criteria, assessment or request, below the view's title. */
const InspectedView = ({
  focusedId,
  inspection,
  entries,
  ...list
}: EntriesProps & { focusedId?: string; inspection: ReviewInspection }) => {
  const { application, round } = list;
  if (inspection.kind === "requests") {
    return <ReviewRequestHistory requests={application.reviews.requests} />;
  }
  if (inspection.kind === "criteria") {
    return (
      <>
        {entries.latest[0] && <PersonIdentity name={entries.latest[0].reviewer} nameAs="outline" />}
        <AssessmentCriteria
          version={inspection.version}
          criteria={round.criteria}
          criteriaVersion={round.criteriaVersion}
        />
      </>
    );
  }
  return (
    <InspectedEntries {...list} entries={entries} focusedId={focusedId} inspection={inspection} />
  );
};

/** One inspected assessment or request: its entries below the view's own heading, outside sections. */
const InspectedEntries = ({
  focusedId,
  inspection,
  entries: { latest, pending },
  ...list
}: EntriesProps & { focusedId?: string; inspection: ReviewInspection }) => {
  const { t } = useTranslation("reviews");
  return (
    <>
      {focusedId && !latest.length && !pending.length && <p>{t("selectedUnavailable")}</p>}
      {latest.length > 0 && <AssessmentEntries {...list} latest={latest} inspection={inspection} />}
      {pending.length > 0 && (
        <section aria-label={t("awaitingTitle")}>
          <PendingRequests {...list} pending={pending} showDetails={Boolean(focusedId)} />
        </section>
      )}
    </>
  );
};

/**
 * The reviews overview: assessments and awaiting requests as sections. Requests without any
 * assessment yet leave out the empty assessments section, so the reading heading and its actions
 * move to the first section shown.
 */
const AssessmentOverview = ({
  title,
  heading,
  headerActions,
  entries: { latest, pending },
  ...list
}: EntriesProps &
  Pick<ReviewContentProps, "title" | "headerActions"> & {
    heading: Ref<HTMLHeadingElement>;
  }) => {
  const { t } = useTranslation("reviews");
  const { inspect, application } = list;
  const state = application.reviews;
  const showAssessments = latest.length > 0 || pending.length === 0;
  const lead = { headingRef: heading, actions: headerActions };

  return (
    <Sections
      footer={
        state.requests.length > 0 && (
          <Button
            variant="quiet"
            alignment="start"
            data-review-action="requests"
            onPress={() => inspect({ kind: "requests" })}
          >
            {t("requestHistory")} <Count>{state.requests.length}</Count>
          </Button>
        )
      }
    >
      {showAssessments && (
        <Section
          title={title ?? t("title")}
          count={latest.length > 0 ? latest.length : undefined}
          {...lead}
        >
          {!state.assessments.length && !state.requests.length && <p>{t("noReviews")}</p>}
          {latest.length > 0 && <AssessmentEntries {...list} latest={latest} inspection={null} />}
        </Section>
      )}
      {pending.length > 0 && (
        <Section
          title={t("awaitingTitle")}
          count={pending.length}
          {...(showAssessments ? {} : lead)}
        >
          <PendingRequests {...list} pending={pending} showDetails={false} />
        </Section>
      )}
    </Sections>
  );
};

const ReviewReadingBack = ({
  previous,
  back,
}: {
  previous: ReviewInspection | null;
  back: () => void;
}) => {
  const { t } = useTranslation("reviews");
  return (
    <Button variant="quiet" alignment="start" onPress={back}>
      <Icon name="left" />
      {t(inspectionReturnLabel(previous))}
    </Button>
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
