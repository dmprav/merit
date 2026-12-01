import { useTranslation } from "react-i18next";

import { Button } from "@merit/ui/button";
import { Notice } from "@merit/ui/notice";

import type { useReviewer } from "../../controllers/reviewer/use-reviewer";

export type ReviewerWork = ReturnType<typeof useReviewer>;

/**
 * Reports a failed request with a refresh where reloading the assignment can help. Pass
 * offerRefresh=false where a retry beside it already offers the recovery.
 */
export const ReviewerFeedback = ({
  work,
  offerRefresh = true,
}: {
  work: ReviewerWork;
  offerRefresh?: boolean;
}) => {
  const { t } = useTranslation("reviewer");
  const error = work.error;
  const status = work.page.assignment.status;
  const accessExplained = ["cancelled", "declined", "conflict"].includes(status);
  const closureExplained =
    work.page.material &&
    ((error === "roundEnded" && work.page.assignment.endedAt) ||
      (error === "applicationWithdrawn" &&
        !work.page.work.available &&
        work.page.work.reason === "application_withdrawn"));
  if (!error || closureExplained || (error === "accessLost" && accessExplained)) {
    return null;
  }
  return (
    <Notice
      appearance="inline"
      role="alert"
      tone="danger"
      actions={
        offerRefresh &&
        error !== "submissionInvalid" &&
        error !== "draftInvalid" && (
          <Button variant="quiet" onPress={() => void work.refresh()}>
            {t("refresh")}
          </Button>
        )
      }
    >
      {t(error)}
    </Notice>
  );
};
