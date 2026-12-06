import { useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import type { IntakeState } from "@merit/applications-web/contracts";
import { pdfReferenceItems, SubmittedPdfReferences } from "@merit/applications-web/intake";
import { ApplicationIntake } from "@merit/applications-web/work";
import { isWithdrawn } from "@merit/applications/domain";
import { RemotePagedContent } from "@merit/query/pages";
import {
  AiReviewContent,
  AiReviewFeedback,
  useAiReviewWork,
  type AiReviewWork,
} from "@merit/reviews-web/ai-review";
import { ReviewWork, type ReviewWorkspace } from "@merit/reviews-web/work";
import { ActionMenu } from "@merit/ui/action-menu";
import { Badge } from "@merit/ui/badge";
import { Button } from "@merit/ui/button";
import { Icon } from "@merit/ui/icon";
import { PageHeader } from "@merit/ui/page-header";
import { PagedContent } from "@merit/ui/paged-content";
import {
  ReferencePane,
  ReferenceSwitcher,
  ReferenceWorkspace,
} from "@merit/ui/reference-workspace";
import { SectionHeader } from "@merit/ui/section-header";

import type { ApplicationViewProps, ApplicationLayoutProps } from "./application-view-props";
import { ApplicationWorkPane } from "./application-work-pane";
import { ApplicationAuditHistory } from "./history/application-audit-history";
import { ApplicationHistory } from "./history/application-history";
import { useApplicationNavigation, type ApplicationReference } from "./use-application-navigation";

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

const ApplicationLayout = (props: ApplicationLayoutProps) => {
  const { t } = useTranslation(["fundingRounds", "reviews"]);
  const { editor, content, review, aiReview, state } = props;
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
          {review.feedback?.(() => {
            aiReview?.reading.close();
            state.changeReference("reviews", false);
            requestAnimationFrame(() => {
              if (document.activeElement === document.body) {
                review.reading.heading.current?.focus();
              }
            });
          })}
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
