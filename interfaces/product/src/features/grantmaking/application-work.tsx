import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, type LinkOptions } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApplicationDecision } from "@merit/decisions-web/work";
import { ApplicationView } from "@merit/grantmaking-web/applications";
import type { ApplicationData } from "@merit/grantmaking-web/contracts/pages";
import { RecommendationJudgment } from "@merit/recommendations-web/judgment";
import { ApplicationRecommendation } from "@merit/recommendations-web/recommendations";

import { AppPage } from "../../app/app-shell";
import { PinButton } from "../navigation/pin-button";
import { setMeritAiConsent } from "../workspace/data/merit-ai-settings";
import { MeritAiConsentDialog } from "../workspace/merit-ai-consent";

type ApplicationWorkProps = {
  demoConsentWorkspace?: string;
  data: ApplicationData;
  roundLocation: LinkOptions;
  returnLocation?: LinkOptions;
  tab?: "reviews";
  onTabChange: (tab: "evidence" | "reviews") => void | Promise<void>;
};

export const ApplicationScreen = ({
  roundsLocation,
  applicationsLocation,
  ...props
}: Omit<ApplicationWorkProps, "returnLocation"> & {
  roundsLocation: LinkOptions;
  applicationsLocation?: LinkOptions;
}) => {
  const { t } = useTranslation("web");

  return (
    <AppPage
      contained
      breadcrumbAction={
        <PinButton
          target={{ kind: "application", id: props.data.application.id }}
          title={props.data.application.title}
        />
      }
      breadcrumb={[
        ...(applicationsLocation
          ? [
              <Link key="applications" {...applicationsLocation} activeOptions={{ exact: true }}>
                {t("navigation.applications")}
              </Link>,
            ]
          : [
              <Link key="rounds" {...roundsLocation} activeOptions={{ exact: true }}>
                {t("navigation.rounds")}
              </Link>,
              <Link key="round" {...props.roundLocation} activeOptions={{ exact: true }}>
                {props.data.round.title}
              </Link>,
            ]),
        props.data.application.title,
      ]}
    >
      <ApplicationWork {...props} returnLocation={applicationsLocation} />
    </AppPage>
  );
};

const useDemoReviewConsent = (
  review: ApplicationData["aiReview"],
  demoConsentWorkspace?: string,
) => {
  const client = useQueryClient();
  const nextRun = useRef<(() => Promise<void>) | null>(null);
  const [consentOpen, setConsentOpen] = useState(false);
  const consent = useMutation({
    mutationFn: (slug: string) => setMeritAiConsent(client, slug, true),
  });
  const aiReview =
    review && demoConsentWorkspace
      ? {
          ...review,
          requestConsent: (start: () => Promise<void>) => {
            consent.reset();
            nextRun.current = start;
            setConsentOpen(true);
          },
        }
      : review;
  const dialog = demoConsentWorkspace && (
    <MeritAiConsentDialog
      open={consentOpen}
      onOpenChange={setConsentOpen}
      onAccept={() =>
        consent.mutate(demoConsentWorkspace, {
          onSuccess: () => {
            setConsentOpen(false);
            const start = nextRun.current;
            nextRun.current = null;
            void start?.();
          },
        })
      }
      pending={consent.isPending}
      error={consent.isError}
    />
  );
  return { aiReview, dialog };
};

export const ApplicationWork = ({
  data,
  demoConsentWorkspace,
  roundLocation,
  returnLocation,
  tab,
  onTabChange,
}: ApplicationWorkProps) => {
  const navigate = useNavigate();
  const { t } = useTranslation("committeeDecisions");
  const { aiReview, dialog } = useDemoReviewConsent(data.aiReview, demoConsentWorkspace);
  const ended = Boolean(data.round.endedAt);
  return (
    <>
      <ApplicationDecision
        key={`${data.key}/${Boolean(data.intake)}/${ended}/decision`}
        applicationKey={data.key}
        application={data.application}
        round={data.round}
        data={data.decision}
        renderRecommendation={(recommendation) => (
          <RecommendationJudgment
            recommendation={recommendation}
            manager={data.round.manager}
            applicationVersion={data.application.version}
          />
        )}
      >
        {(decision) => (
          <ApplicationRecommendation
            key={`${data.key}/${Boolean(data.intake)}`}
            applicationKey={data.key}
            application={data.application}
            round={data.round}
            data={data.recommendation}
          >
            {(recommendation) => (
              <ApplicationView
                readOnly={ended}
                round={data.round}
                application={data.application}
                intake={
                  data.intake
                    ? {
                        data: data.intake,
                        onDeleted: () => navigate(returnLocation ?? roundLocation),
                      }
                    : undefined
                }
                reviewData={data.reviews}
                aiReviewData={aiReview}
                tab={tab}
                onTabChange={onTabChange}
                recommendationAction={recommendation.action}
                recommendationHeadingRef={recommendation.headingRef}
                decisionVersions={data.decision.versions}
                decisionAction={decision.action}
                decisionHeadingRef={decision.headingRef}
                recoveryActions={{
                  decision: decision.recoveryAction,
                  recommendation: recommendation.recoveryAction,
                }}
                editor={decision.editor ?? recommendation.editor}
                editorTitle={decision.editor ? t("section.title") : undefined}
                editorJumpLabel={decision.editor ? t("editor.jumpTo") : undefined}
                editorCloseAction={
                  decision.editor ? decision.closeAction : recommendation.closeAction
                }
              />
            )}
          </ApplicationRecommendation>
        )}
      </ApplicationDecision>
      {dialog}
    </>
  );
};
