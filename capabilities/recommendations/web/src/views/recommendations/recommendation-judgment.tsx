import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useFormat } from "@merit/i18n/format";
import type { Recommendation } from "@merit/recommendations/domain";
import { ActionProvenance } from "@merit/ui/action-provenance";
import { Button } from "@merit/ui/button";
import { Judgment } from "@merit/ui/judgment";
import { Reading } from "@merit/ui/layout";
import { CalendarDate } from "@merit/ui/timestamp";

import { recommendationPositionKeys } from "./messages";

/**
 * A saved recommendation as the manager made it: who, when, position, proposed amount, basis, and
 * reasoning. The caller supplies the section and title around it, so the overview and the editors
 * present one recommendation the same way.
 */
export const RecommendationJudgment = ({
  recommendation,
  manager,
  applicationVersion,
  action,
  onInspectVersion,
}: {
  recommendation: Recommendation;
  /** The author shown when the recommendation records none. */
  manager: string;
  /** The current application version; the basis is noted only when the recommendation differs. */
  applicationVersion: number;
  action?: ReactNode;
  onInspectVersion?: (version: number) => void;
}) => {
  const { t } = useTranslation("fundingRecommendations");
  const { money } = useFormat();
  const basis = recommendation.recorded?.applicationVersion;

  return (
    <Judgment
      author={recommendation.author?.name ?? manager}
      meta={
        <>
          {recommendation.recorded && <CalendarDate value={recommendation.recorded.date} />}
          {recommendation.author?.provenance && (
            <ActionProvenance value={recommendation.author.provenance} />
          )}
        </>
      }
      action={action}
      summary={
        <>
          <strong>{t(recommendationPositionKeys[recommendation.position])}</strong>
          {recommendation.position !== "Defer" && (
            <span>
              {t("applications.proposedAmount", { amount: money(recommendation.allocation) })}
            </span>
          )}
        </>
      }
      basis={
        // The current version needs no note; an earlier or unknown basis qualifies the position.
        basis !== applicationVersion && (
          <>
            <span>
              {basis == null
                ? t("workspace.basisUnknown")
                : t("workspace.earlierBasis", { version: basis })}
            </span>
            {basis != null && onInspectVersion && (
              <Button variant="quiet" onPress={() => onInspectVersion(basis)}>
                {t("workspace.compareChanges")}
              </Button>
            )}
          </>
        )
      }
    >
      <Reading prose={false} as="p">
        {recommendation.reasoning}
      </Reading>
    </Judgment>
  );
};
