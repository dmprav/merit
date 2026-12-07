import { type ComponentProps, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { Judgment } from "@merit/ui/judgment";
import { Stack } from "@merit/ui/layout";
import { Section } from "@merit/ui/sections";
import { Text } from "@merit/ui/text";
import { useEventToast } from "@merit/ui/toast";

import type {
  RecommendationApplication,
  RecommendationRound,
  RecommendationData,
} from "../../contracts/recommendations";
import { useRecommendation } from "../../controllers/recommendations/use-recommendation";
import { RecommendationEditor } from "./recommendation-editor";
import { RecommendationJudgment } from "./recommendation-judgment";

type ApplicationRecommendationProps = Pick<
  ComponentProps<typeof RecommendationEditor>,
  "application" | "round" | "onClose" | "children"
> & {
  applicationKey: string;
  data: RecommendationData;
};

export const ApplicationRecommendation = ({
  applicationKey,
  application,
  round,
  data,
  onClose,
  children,
}: ApplicationRecommendationProps) => {
  const { t } = useTranslation("fundingRecommendations");
  const { draft, conflict, saved, save, updateDraft, ready } = useRecommendation(
    applicationKey,
    application.version,
    data,
  );
  useEventToast(saved, { tone: "success", message: t("editor.saved") });

  return (
    <>
      <RecommendationEditor
        key={applicationKey}
        application={application}
        round={round}
        ready={ready}
        draft={draft}
        conflict={conflict}
        onDraftChange={updateDraft}
        onSave={save}
        onClose={onClose}
      >
        {children}
      </RecommendationEditor>
    </>
  );
};

export const ApplicationRecommendationSummary = ({
  application,
  manager,
  action,
  headingRef,
  onInspectVersion,
}: {
  onInspectVersion?: (version: number) => void;
  application: RecommendationApplication;
  manager: RecommendationRound["manager"];
  action?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
}) => {
  const { t } = useTranslation("fundingRecommendations");
  const recommendation = application.managerRecommendation;
  if (application.intakeStatus === "in_preparation" && !recommendation) {
    return action;
  }

  return (
    <Section title={t("applications.recommendation")} headingRef={headingRef}>
      {recommendation ? (
        <RecommendationJudgment
          recommendation={recommendation}
          manager={manager}
          applicationVersion={application.version}
          action={action}
          onInspectVersion={onInspectVersion}
        />
      ) : (
        <Stack gap={1}>
          <Judgment author={manager} action={action} />
          <Text as="p" variant="missing">
            {t("applications.notRecommended")}
          </Text>
        </Stack>
      )}
    </Section>
  );
};
