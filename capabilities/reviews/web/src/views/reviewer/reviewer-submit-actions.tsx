import { useTranslation } from "react-i18next";

import { Button } from "@merit/ui/button";
import { Inline } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { Text } from "@merit/ui/text";

import { ReviewerFeedback, type ReviewerWork } from "./reviewer-feedback";
import styles from "./reviewer.module.css";

const DraftSaveStatus = ({
  busy,
  dirty,
  amending,
  paused,
}: {
  paused: boolean;
  busy: boolean;
  dirty: boolean;
  amending: boolean;
}) => {
  const { t } = useTranslation("reviewer");
  return (
    <div role="status">
      <Text as="p" variant="supporting">
        {/* An amendment is read with the earlier versions, so only a first draft is private. */}
        {t(
          busy
            ? "saving"
            : paused
              ? "autosavePaused"
              : dirty
                ? "unsaved"
                : amending
                  ? "saved"
                  : "savedPrivate",
        )}
      </Text>
    </div>
  );
};

export const ReviewerSubmitActions = ({
  work,
  onInvalid,
}: {
  work: ReviewerWork;
  onInvalid: () => void;
}) => {
  const { t } = useTranslation("reviewer");
  const amending = Boolean(work.page.assessment);
  const canRetry =
    work.error === "unavailable" &&
    work.dirty &&
    !work.autosavePaused &&
    !work.submissionPending &&
    !work.needsAssignmentRead;
  return (
    <>
      <div className={styles.footerFeedback}>
        {work.problems.includes("content") && (
          <Notice appearance="inline" role="alert" tone="danger">
            {t("contentInvalid")}
          </Notice>
        )}
        <ReviewerFeedback work={work} offerRefresh={!canRetry} />
        {/* Who reads an amendment stays beside the command that sends it. */}
        {amending && (
          <Text as="p" variant="supporting">
            {t("amendmentHelp")}
          </Text>
        )}
      </div>
      {/* One row: whether the draft is saved, then the commands that act on it. */}
      <DraftSaveStatus
        busy={work.busy}
        dirty={work.dirty}
        amending={amending}
        paused={work.autosavePaused}
      />
      <Inline align="center">
        {work.conflict?.draft && (
          <>
            <Button
              variant="secondary"
              isDisabled={work.busy || work.needsAssignmentRead}
              onPress={() => void work.saveMyDraft()}
            >
              {t("saveMyDraft")}
            </Button>
            <Button
              variant="quiet"
              isDisabled={work.busy || work.needsAssignmentRead}
              onPress={() => void work.restoreSavedDraft()}
            >
              {t("useSavedDraft")}
            </Button>
          </>
        )}
        {amending && (
          <Button
            variant="quiet"
            isDisabled={work.busy || work.submissionPending || work.autosavePaused}
            onPress={work.discardAmendment}
          >
            {t("discardAmendment")}
          </Button>
        )}
        {canRetry && (
          <Button variant="secondary" isDisabled={work.busy} onPress={() => void work.save()}>
            {t("retry")}
          </Button>
        )}
        {amending && (
          <Button
            variant="secondary"
            isDisabled={work.submissionPending}
            onPress={work.closeAmendment}
          >
            {t("close")}
          </Button>
        )}
        <Button
          isDisabled={work.busy || work.autosavePaused || work.needsAssignmentRead}
          onPress={async () => {
            if ((await work.submit()) === "invalid") {
              onInvalid();
            }
          }}
        >
          {t(amending ? "amend" : "submit")}
        </Button>
      </Inline>
    </>
  );
};
