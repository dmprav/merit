import { type ReactNode, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import { ApplicationDecisionSummary } from "@merit/decisions-web/decisions";
import type { DecisionVersion } from "@merit/decisions/domain";
import type {
  ApplicationRoundContext,
  ApplicationView as Application,
} from "@merit/grantmaking/api";
import { ApplicationRecommendationSummary } from "@merit/recommendations-web/work";
import { AiReviewOverview, type AiReviewWork } from "@merit/reviews-web/ai-review";
import { ReviewOverview, type ReviewWorkspace } from "@merit/reviews-web/work";
import { WorkPane } from "@merit/ui/reference-workspace";
import { Sections } from "@merit/ui/sections";

import type { ApplicationLayoutProps } from "./application-view-props";
import styles from "./application-view.module.css";

const workTitle = (
  active: boolean,
  editing: boolean,
  editorTitle: string,
  review: ReviewWorkspace,
) => active && (editing ? editorTitle : review.editorTitle);

const overviewActions = ({
  locked,
  recoveryActions,
  decisionAction,
  recommendationAction,
}: ApplicationLayoutProps) => {
  if (locked) {
    return {
      recommendationAction: recoveryActions?.recommendation,
      decisionAction: recoveryActions?.decision,
    };
  }
  return { decisionAction, recommendationAction };
};

export const ApplicationWorkPane = (props: ApplicationLayoutProps) => {
  const {
    editor,
    editorCloseAction,
    application,
    round,
    content,
    locked,
    decisionVersions,
    editorTitle,
    review,
    aiReview,
    state,
  } = props;
  const { t } = useTranslation(["fundingRounds", "reviews"]);
  const { changeReference } = state;
  // Until a recommendation exists, an application in preparation offers to start one last.
  const preparing =
    application.intakeStatus === "in_preparation" && !application.managerRecommendation;
  const active = Boolean(editor) || review.active;
  const title = workTitle(
    active,
    Boolean(editor),
    editorTitle ?? t("applications.recommendation"),
    review,
  );
  return (
    <WorkPane
      label={t("workspace.title")}
      fill={Boolean(editor) || review.fill}
      title={title}
      titleRef={preparing ? props.recommendationHeadingRef : undefined}
      titleActions={editor ? editorCloseAction : review.editorCloseAction}
    >
      <ApplicationTaskContent editor={editor} review={review} />
      {!active && (
        <ApplicationWorkOverview
          application={application}
          manager={round.manager}
          onInspectVersion={state.inspectHistory}
          overview={content.overview}
          preparing={preparing}
          decisionHeadingRef={props.decisionHeadingRef}
          recommendationHeadingRef={props.recommendationHeadingRef}
          readOnly={locked}
          {...overviewActions(props)}
          decisionVersions={decisionVersions}
          actions={review.actions}
          aiReview={aiReview}
          onShowAll={() => {
            aiReview?.reading.close();
            review.reading.showAll();
            changeReference("reviews");
          }}
          onSelect={(id) => {
            aiReview?.reading.close();
            changeReference("reviews", false);
            review.reading.openReview(id);
          }}
          onSelectAiReview={(id) => {
            changeReference("reviews", false);
            aiReview?.reading.open(id);
          }}
          triggerRef={review.reading.registerTrigger}
        />
      )}
    </WorkPane>
  );
};

const ApplicationTaskContent = ({
  editor,
  review,
}: {
  editor?: ReactNode;
  review: ReviewWorkspace;
}) => (
  <>
    {editor && <div className={styles.recommendation}>{editor}</div>}
    <div
      hidden={Boolean(editor) || !review.active}
      className={review.fill ? styles.recommendation : undefined}
    >
      {review.editor}
    </div>
  </>
);

type WorkOverviewProps = Omit<ComponentProps<typeof ReviewOverview>, "application"> & {
  application: Application;
  aiReview: AiReviewWork | null;
  onSelectAiReview: (id: string) => void;
  manager: ApplicationRoundContext["manager"];
  overview: ReactNode;
  preparing: boolean;
  readOnly: boolean;
  recommendationAction?: ReactNode;
  decisionVersions?: readonly DecisionVersion[];
  decisionAction?: ReactNode;
  decisionHeadingRef?: ApplicationLayoutProps["decisionHeadingRef"];
  recommendationHeadingRef?: ApplicationLayoutProps["recommendationHeadingRef"];
  onInspectVersion: (version: number) => void;
};

/** The committee decision and the manager's recommendation, each with its action while work is accepted. */
const ApplicationJudgments = ({
  application,
  manager,
  recommendationAction,
  decisionVersions,
  decisionAction,
  decisionHeadingRef,
  recommendationHeadingRef,
  onInspectVersion,
  preparing,
}: Pick<
  WorkOverviewProps,
  | "application"
  | "manager"
  | "recommendationAction"
  | "decisionVersions"
  | "decisionAction"
  | "decisionHeadingRef"
  | "recommendationHeadingRef"
  | "onInspectVersion"
> & { preparing: boolean }) => (
  <>
    {decisionVersions && (
      <ApplicationDecisionSummary
        versions={decisionVersions}
        action={decisionAction}
        headingRef={decisionHeadingRef}
      />
    )}
    {!preparing && (
      <ApplicationRecommendationSummary
        application={application}
        manager={manager}
        action={recommendationAction}
        headingRef={recommendationHeadingRef}
        onInspectVersion={onInspectVersion}
      />
    )}
  </>
);

const ApplicationWorkOverview = ({
  application,
  overview,
  preparing,
  readOnly,
  recommendationAction,
  onShowAll,
  onSelect,
  triggerRef,
  actions,
  aiReview,
  onSelectAiReview,
  ...judgments
}: WorkOverviewProps) => {
  return (
    <Sections footer={preparing && recommendationAction}>
      {overview}
      <ApplicationJudgments
        {...judgments}
        application={application}
        recommendationAction={recommendationAction}
        preparing={preparing}
      />
      <ReviewOverview
        application={application}
        onShowAll={onShowAll}
        onSelect={onSelect}
        triggerRef={triggerRef}
        actions={actions}
      />
      {aiReview && (
        <AiReviewOverview work={aiReview} onSelect={onSelectAiReview} readOnly={readOnly} />
      )}
    </Sections>
  );
};
