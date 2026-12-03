import { useState, type ReactNode, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import type { IntakeState } from "@merit/applications-web/contracts";
import { pdfReferenceItems, SubmittedPdfReferences } from "@merit/applications-web/intake";
import { ApplicationIntake, type IntakeSession } from "@merit/applications-web/work";
import { isWithdrawn } from "@merit/applications/domain";
import { ApplicationDecisionSummary } from "@merit/decisions-web/decisions";
import type { DecisionVersion } from "@merit/decisions/domain";
import type {
  ApplicationRoundContext,
  ApplicationView as Application,
} from "@merit/grantmaking/api";
import { RemotePagedContent } from "@merit/query/pages";
import { ApplicationRecommendationSummary } from "@merit/recommendations-web/work";
import {
  AiReviewContent,
  AiReviewFeedback,
  AiReviewOverview,
  useAiReviewWork,
  type AiReviewWork,
} from "@merit/reviews-web/ai-review";
import type { ReviewData } from "@merit/reviews-web/contracts";
import type { AiReviewData } from "@merit/reviews-web/contracts/ai-review";
import { ReviewWork, ReviewOverview, type ReviewWorkspace } from "@merit/reviews-web/work";
import { ActionMenu } from "@merit/ui/action-menu";
import { Badge } from "@merit/ui/badge";
import { Button } from "@merit/ui/button";
import { Icon } from "@merit/ui/icon";
import { PageHeader } from "@merit/ui/page-header";
import { PagedContent } from "@merit/ui/paged-content";
import { PanelSections } from "@merit/ui/panel-section";
import {
  ReferencePane,
  ReferenceSwitcher,
  ReferenceWorkspace,
  WorkPane,
} from "@merit/ui/reference-workspace";
import { SectionHeader } from "@merit/ui/section-header";

import styles from "./application-view.module.css";
import { ApplicationAuditHistory } from "./history/application-audit-history";
import { ApplicationHistory } from "./history/application-history";
import { useApplicationNavigation, type ApplicationReference } from "./use-application-navigation";

type ApplicationViewProps = {
  readOnly?: boolean;
  application: Application;
  round: ApplicationRoundContext;
  navigation?: ReactNode;
  editor?: ReactNode;
  editorCloseAction?: ReactNode;
  intake?: IntakeSession;
  reviewData?: ReviewData | null;
  aiReviewData?: AiReviewData | null;
  intakeState?: IntakeState;
  recommendationAction?: ReactNode;
  /** The committee's decision versions, newest first, shown above the recommendation. */
  decisionVersions?: readonly DecisionVersion[];
  decisionAction?: ReactNode;
  recoveryActions?: { recommendation?: ReactNode; decision?: ReactNode };
  /** Names the open editor in the work pane; the recommendation unless another is open. */
  editorTitle?: string;
  /** Labels the jump to the open editor; the recommendation's unless another is open. */
  editorJumpLabel?: string;
  tab?: "evidence" | "reviews";
  onTabChange?: (tab: "evidence" | "reviews") => void;
};

export const ApplicationView = (props: ApplicationViewProps) => {
  const {
    application,
    round,
    readOnly = false,
    editor,
    intake,
    reviewData,
    intakeState,
    tab = "evidence",
    onTabChange,
  } = props;
  // A withdrawn application keeps its reviews and recommendation readable but accepts no work.
  const locked = readOnly || isWithdrawn(application);
  const aiReview = useAiReviewWork(props.aiReviewData);
  const history = intake?.data.state.history ?? intakeState?.history ?? [];
  return (
    <ReviewWork
      application={application}
      round={round}
      data={locked && !round.endedAt ? null : reviewData}
      readOnly={Boolean(round.endedAt)}
      disabled={Boolean(editor)}
      availableApplicationVersions={
        intake?.data.state.materialVersions ??
        intakeState?.materialVersions ??
        (intake || intakeState
          ? history.flatMap((entry) =>
              [entry.before?.version, entry.after?.version].filter(
                (version) => version !== undefined,
              ),
            )
          : undefined)
      }
    >
      {(review) => (
        <ApplicationWorkspace
          {...props}
          review={review}
          aiReview={aiReview}
          locked={locked}
          history={history}
          tab={tab}
          onTabChange={onTabChange}
        />
      )}
    </ReviewWork>
  );
};

const ApplicationWorkspace = (
  props: ApplicationViewProps & {
    review: ReviewWorkspace;
    locked: boolean;
    history: NonNullable<IntakeState["history"]>;
    aiReview: AiReviewWork | null;
  },
) => {
  const { application, intake, editor, review, tab = "evidence", onTabChange } = props;
  const state = useApplicationNavigation({
    tab,
    onTabChange,
    editorOpen: Boolean(editor) || review.active,
  });
  return (
    <ApplicationIntake
      application={application}
      readOnly={props.readOnly}
      session={
        intake && {
          ...intake,
          activity: {
            hasReviews: Boolean(
              application.reviews.requests.length || application.reviews.assessments.length,
            ),
            hasRecommendation: application.managerRecommendation !== null,
            outstandingReviews: application.reviews.requests.filter(
              (request) => request.status === "outstanding",
            ).length,
          },
        }
      }
      onReveal={state.revealIntake}
    >
      {(content) => <ApplicationLayout {...props} content={content} state={state} />}
    </ApplicationIntake>
  );
};

type ApplicationLayoutProps = ApplicationViewProps & {
  locked: boolean;
  content: Parameters<ComponentProps<typeof ApplicationIntake>["children"]>[0];
  state: ReturnType<typeof useApplicationNavigation>;
  history: NonNullable<IntakeState["history"]>;
  review: ReviewWorkspace;
  aiReview: AiReviewWork | null;
};

const ApplicationLayout = (props: ApplicationLayoutProps) => {
  const { t } = useTranslation(["fundingRounds", "reviews"]);
  const { editor, content, review, aiReview } = props;
  const labels: Record<ApplicationReference, string> = {
    evidence: t("workspace.submission"),
    // The AI review shares the reviews pane but is not an assessment, so it names itself while shown.
    reviews: t(aiReview?.reading.selected ? "workspace.aiReview" : "workspace.assessments"),
    history: t("workspace.history"),
    details: t("workspace.details"),
  };

  return (
    <ReferenceWorkspace
      header={<ApplicationHeader {...props} />}
      toWorkLabel={
        editor
          ? (props.editorJumpLabel ?? t("workspace.toEditor"))
          : t(review.active ? "workspace.toReviewTask" : "workspace.toOverview")
      }
      toReferenceLabel={t("workspace.browseReference")}
      after={
        <>
          {content.feedback}
          {review.feedback}
          {aiReview && <AiReviewFeedback work={aiReview} />}
        </>
      }
    >
      <ApplicationReferencePane {...props} labels={labels} />
      <ApplicationWorkPane {...props} />
    </ReferenceWorkspace>
  );
};

const ApplicationHeader = ({ application, content, navigation, round }: ApplicationLayoutProps) => {
  const { t } = useTranslation(["fundingRounds", "reviews"]);
  return (
    <PageHeader
      density="compact"
      title={content.title}
      status={round.endedAt && <Badge>{t("closure.ended")}</Badge>}
      description={application.submission?.organization}
      actions={
        <>
          {navigation}
          {content.menu.items.length > 0 && (
            <ActionMenu
              label={t("intake.moreActions")}
              trigger={
                <Button
                  variant="quiet"
                  iconOnly
                  isDisabled={content.menu.disabled}
                  aria-label={t("intake.moreActions")}
                >
                  <Icon name="more" />
                </Button>
              }
              items={content.menu.items}
              onAction={content.menu.onAction}
            />
          )}
        </>
      }
    />
  );
};

const ApplicationReferencePane = ({
  labels,
  application,
  content,
  state,
  history,
  intake,
  review,
  aiReview,
}: ApplicationLayoutProps & { labels: Record<ApplicationReference, string> }) => {
  const { t } = useTranslation(["fundingRounds", "reviews"]);
  const {
    reference: requestedReference,
    referenceViewport,
    referenceMenu,
    changeReference,
    historyHeading,
    historyFrom,
    historyVisit,
  } = state;
  const pdfs = intake ? content.referencePdfs : [];
  const pdfItems = pdfReferenceItems(pdfs);
  const reference =
    requestedReference in labels || pdfItems.some((item) => item.id === requestedReference)
      ? requestedReference
      : "evidence";
  return (
    <ReferencePane
      label={t("workspace.reference")}
      viewportRef={referenceViewport}
      toolbar={
        <ReferenceSwitcher
          label={t("workspace.reference")}
          triggerLabel={(name) => t("workspace.referenceLabel", { name })}
          section={{ label: t("workspace.submittedPdfs"), items: pdfItems }}
          options={labels}
          selected={reference}
          onChange={changeReference}
          triggerRef={referenceMenu}
        />
      }
    >
      {Object.entries(labels).map(([key, label]) => (
        <div
          key={key}
          role={key === "reviews" || key === "history" ? undefined : "region"}
          aria-label={key === "reviews" || key === "history" ? undefined : label}
          hidden={reference !== key}
        >
          {key === "history" && (
            <SectionHeader title={labels.history} headingRef={historyHeading} />
          )}
          {key === "evidence" ? (
            content.evidence
          ) : key === "reviews" ? (
            <>
              <div hidden={Boolean(aiReview?.reading.selected)}>
                {review.content(state.inspectHistory)}
              </div>
              {aiReview && (
                <AiReviewContent work={aiReview} onInspectVersion={state.inspectHistory} />
              )}
            </>
          ) : key === "details" ? (
            content.details
          ) : (
            <RemotePagedContent
              source={intake?.data.historySource}
              entries={history}
              active={reference === "history"}
            >
              {(page) => (
                <PagedContent {...page}>
                  {(entries, hasMore) => (
                    <ApplicationHistoryContent
                      key={`${application.id}:${historyVisit}`}
                      application={application}
                      history={entries}
                      hasMore={hasMore}
                      initialFromVersion={historyFrom}
                    />
                  )}
                </PagedContent>
              )}
            </RemotePagedContent>
          )}
        </div>
      ))}
      {intake && (
        <SubmittedPdfReferences
          pdfs={pdfs}
          workspaceSlug={intake.data.workspaceSlug}
          address={{ applicationId: intake.data.publicId }}
          selected={reference}
        />
      )}
    </ReferencePane>
  );
};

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

const ApplicationWorkPane = (props: ApplicationLayoutProps) => {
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
      titleActions={editor ? editorCloseAction : review.editorCloseAction}
    >
      <ApplicationTaskContent editor={editor} review={review} />
      {!active && (
        <ApplicationWorkOverview
          application={application}
          manager={round.manager}
          onInspectVersion={state.inspectHistory}
          overview={content.overview}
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
  readOnly: boolean;
  recommendationAction?: ReactNode;
  decisionVersions?: readonly DecisionVersion[];
  decisionAction?: ReactNode;
  onInspectVersion: (version: number) => void;
};

/** The committee decision and the manager's recommendation, each with its action while work is accepted. */
const ApplicationJudgments = ({
  application,
  manager,
  recommendationAction,
  decisionVersions,
  decisionAction,
  onInspectVersion,
  preparing,
}: Pick<
  WorkOverviewProps,
  | "application"
  | "manager"
  | "recommendationAction"
  | "decisionVersions"
  | "decisionAction"
  | "onInspectVersion"
> & { preparing: boolean }) => (
  <>
    {decisionVersions && (
      <ApplicationDecisionSummary versions={decisionVersions} action={decisionAction} />
    )}
    {!preparing && (
      <ApplicationRecommendationSummary
        application={application}
        manager={manager}
        action={recommendationAction}
        onInspectVersion={onInspectVersion}
      />
    )}
  </>
);

const ApplicationWorkOverview = ({
  application,
  overview,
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
  // Until a recommendation exists, an application in preparation offers to start one last.
  const preparing =
    application.intakeStatus === "in_preparation" && !application.managerRecommendation;
  return (
    <PanelSections>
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
      {preparing && recommendationAction}
    </PanelSections>
  );
};

const ApplicationHistoryContent = (props: ComponentProps<typeof ApplicationHistory>) => {
  const [inspectingAudit, setInspectingAudit] = useState(false);
  return (
    <>
      <div hidden={inspectingAudit}>
        <ApplicationHistory {...props} />
      </div>
      {Boolean(props.history.length) && (
        <ApplicationAuditHistory history={props.history} onInspect={setInspectingAudit} />
      )}
    </>
  );
};
