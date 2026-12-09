import { type ComponentProps, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import type { DecisionVersion } from "@merit/decisions/domain";
import { Section } from "@merit/ui/sections";
import { useEventToast } from "@merit/ui/toast";

import type { DecisionData, ManagerRecommendation } from "../../contracts/decisions";
import { useDecision } from "../../controllers/decisions/use-decision";
import { DecisionEditor } from "./decision-editor";
import { DecisionSummary } from "./decision-summary";

type ApplicationDecisionProps<Recommendation extends ManagerRecommendation> = Pick<
  ComponentProps<typeof DecisionEditor<Recommendation>>,
  "application" | "round" | "renderRecommendation" | "onClose" | "children"
> & {
  applicationKey: string;
  data: DecisionData;
};

export const ApplicationDecision = <Recommendation extends ManagerRecommendation>({
  applicationKey,
  application,
  round,
  renderRecommendation,
  data,
  onClose,
  children,
}: ApplicationDecisionProps<Recommendation>) => {
  const { t } = useTranslation("committeeDecisions");
  const { draft, conflict, saved, unchanged, save, updateDraft, ready } = useDecision(
    applicationKey,
    data,
  );
  useEventToast(saved, { tone: "success", message: t("editor.saved") });
  useEventToast(unchanged, { tone: "neutral", message: t("editor.unchanged") });

  return (
    <DecisionEditor
      key={applicationKey}
      application={application}
      round={round}
      versions={data.versions}
      renderRecommendation={renderRecommendation}
      ready={ready}
      draft={draft}
      conflict={conflict}
      onDraftChange={updateDraft}
      onSave={save}
      onClose={onClose}
    >
      {children}
    </DecisionEditor>
  );
};

/** The committee decision section of the application overview, above the recommendation. */
export const ApplicationDecisionSummary = ({
  versions,
  action,
  headingRef,
}: {
  versions: readonly DecisionVersion[];
  action?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
}) => {
  const { t } = useTranslation("committeeDecisions");
  return (
    <Section title={t("section.title")} actions={action} headingRef={headingRef}>
      <DecisionSummary versions={versions} />
    </Section>
  );
};
