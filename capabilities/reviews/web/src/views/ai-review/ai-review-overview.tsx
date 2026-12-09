import { useCallback, useLayoutEffect, useRef, type Ref, type RefCallback } from "react";
import { useTranslation } from "react-i18next";

import { useFormat } from "@merit/i18n/format";
import { Button } from "@merit/ui/button";
import { JudgmentChoice } from "@merit/ui/judgment";
import { Stack } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { Section } from "@merit/ui/sections";
import { Text } from "@merit/ui/text";

import { AiReviewBasis } from "./ai-review-basis";
import { AiReviewSummary } from "./ai-review-summary";
import type { AiReviewWork } from "./use-ai-review-work";

/**
 * The manager's AI review beside the reviewer assessments: the latest run as a choice that opens
 * it in full, then the way to run another, or why one cannot be run.
 */
export const AiReviewOverview = ({
  work,
  onSelect,
  readOnly = false,
}: {
  work: AiReviewWork;
  /** Reveal the reference pane that shows the review, then open it. */
  onSelect: (id: string) => void;
  /** A page that accepts no work shows the saved reviews and offers no run. */
  readOnly?: boolean;
}) => {
  const { t } = useTranslation("aiReview");
  const { timestamp } = useFormat();
  const latest = work.reviews[0];

  return (
    <Section title={t("title")}>
      <Stack gap={3}>
        {latest ? (
          <JudgmentChoice
            ref={(element) => work.reading.registerOverviewTrigger(element)}
            onPress={() => onSelect(latest.id)}
            author={t("author")}
            authorIcon="assistant"
            meta={t("entryMeta", {
              date: timestamp(latest.recordedAt),
              model: latest.model,
            })}
            summary={<AiReviewSummary review={latest} />}
            basis={<AiReviewBasis review={latest} />}
          />
        ) : (
          <Text as="p" variant="missing">
            {t("none")}
          </Text>
        )}
        {!readOnly && <AiReviewRun work={work} />}
      </Stack>
    </Section>
  );
};

const AiReviewRun = ({ work }: { work: AiReviewWork }) => {
  const { explanation, registerRun, returnFocusToRun } = useRunControlFocus();
  return !work.refusal || work.canEnable || work.cancel ? (
    <RunControl work={work} registerRun={registerRun} returnFocusToRun={returnFocusToRun} />
  ) : (
    <RunUnavailable
      work={work}
      refusal={work.refusal}
      explanation={explanation}
      returnFocusToRun={returnFocusToRun}
    />
  );
};

/** Why a run is not offered and how to recheck a refusal made when starting it. */
const RunUnavailable = ({
  work,
  refusal,
  explanation,
  returnFocusToRun,
}: {
  work: AiReviewWork;
  refusal: NonNullable<AiReviewWork["refusal"]>;
  explanation: Ref<HTMLDivElement>;
  returnFocusToRun: RefCallback<HTMLButtonElement>;
}) => {
  const { t } = useTranslation("aiReview");
  return (
    <>
      <div role="status" tabIndex={-1} ref={explanation}>
        <Text as="p" variant="supporting">
          {refusal.availability === "rate_limited" ? (
            <SharedLimit retryAt={refusal.retryAt} prepared={work.reviews.length > 0} />
          ) : (
            t(`availability.${refusal.availability}`)
          )}
        </Text>
      </div>
      {(refusal.availability === "rate_limited" || refusal.availability === "too_large") && (
        <div>
          <RefreshReview work={work} returnFocusToRun={returnFocusToRun} />
        </div>
      )}
    </>
  );
};

/** The shared Merit AI allowance is used up: when live reviews can resume, and what is still here. */
const SharedLimit = ({ retryAt, prepared }: { retryAt: string; prepared: boolean }) => {
  const { t } = useTranslation("aiReview");
  const { timestamp } = useFormat();
  return (
    <>
      {t("limit.resumeAt", { time: timestamp(retryAt) })}
      {prepared && ` ${t("limit.prepared")}`}
    </>
  );
};

const RefreshReview = ({
  work,
  returnFocusToRun,
}: {
  work: AiReviewWork;
  returnFocusToRun: RefCallback<HTMLButtonElement>;
}) => {
  const { t } = useTranslation("aiReview");
  return (
    <Button
      ref={returnFocusToRun}
      variant="quiet"
      alignment="start"
      aria-busy={work.pending}
      aria-disabled={work.pending}
      onPress={work.pending ? undefined : () => void work.refresh()}
    >
      {t("refresh")}
    </Button>
  );
};

const RunFailure = ({
  work,
  returnFocusToRun,
}: {
  work: AiReviewWork;
  returnFocusToRun: RefCallback<HTMLButtonElement>;
}) => {
  const { t } = useTranslation("aiReview");
  const { failure } = work;
  if (!failure || failure.kind === "not_available") {
    return null;
  }
  return (
    <Notice
      appearance="inline"
      tone="danger"
      role="alert"
      actions={
        failure.kind === "unconfirmed" ? (
          <>
            <RefreshReview work={work} returnFocusToRun={returnFocusToRun} />
            {work.retry && (
              <Button
                ref={returnFocusToRun}
                variant="quiet"
                isDisabled={work.pending}
                onPress={() => void work.retry?.()}
              >
                {t("retrySubmission")}
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      {failure.kind === "sharedLimit" ? (
        <SharedLimit retryAt={failure.retryAt} prepared={work.reviews.length > 0} />
      ) : (
        t(failure.kind)
      )}
    </Notice>
  );
};

const RunStatus = ({ work }: { work: AiReviewWork }) => {
  const { t } = useTranslation("aiReview");
  if (!work.running && !work.cancelled) {
    return null;
  }
  const status = work.running
    ? t(work.activeState === "queued" ? "queuedStatus" : "runningStatus")
    : t("cancelled");
  return (
    <Text as="p" variant="supporting">
      <span role="status">
        {status}
        {work.otherRuns > 0 && ` ${t("otherRuns", { count: work.otherRuns })}`}
      </span>
    </Text>
  );
};

const useRunControlFocus = () => {
  const button = useRef<HTMLButtonElement>(null);
  const explanation = useRef<HTMLDivElement>(null);
  const actionHadFocus = useRef(false);

  const returnFocusToRun = useCallback<RefCallback<HTMLButtonElement>>((element) => {
    if (!element) {
      return;
    }
    return () => {
      if (element === document.activeElement) {
        actionHadFocus.current = true;
      }
    };
  }, []);

  const registerRun = useCallback<RefCallback<HTMLButtonElement>>(
    (element) => {
      button.current = element;
      const rememberFocus = returnFocusToRun(element);
      return () => {
        rememberFocus?.();
        button.current = null;
      };
    },
    [returnFocusToRun],
  );

  // The replacement for a focused action may mount in the same commit that removes it.
  useLayoutEffect(() => {
    if (actionHadFocus.current && document.activeElement === document.body) {
      (button.current ?? explanation.current)?.focus();
    }
    actionHadFocus.current = false;
  });

  return { explanation, registerRun, returnFocusToRun };
};

const RunControl = ({
  work,
  registerRun,
  returnFocusToRun,
}: {
  work: AiReviewWork;
  registerRun: RefCallback<HTMLButtonElement>;
  returnFocusToRun: RefCallback<HTMLButtonElement>;
}) => {
  const { t } = useTranslation("aiReview");
  const { failure, pending, provider, reviews } = work;
  const latest = reviews[0];
  const runDisabled = pending || work.running;
  // One button keeps its place, and focus, through a run and a retry.
  const label = work.running
    ? t("running")
    : failure?.kind === "failed"
      ? t("tryAgain")
      : t(latest || failure?.kind === "unconfirmed" ? "runAgain" : "run");
  // A run is the main next step until the latest review is current.
  const variant = latest?.freshness === "current" ? "quiet" : "secondary";
  return (
    <>
      {provider && !work.running && (
        <Text as="p" variant="supporting">
          {t("sends", { provider: provider.provider, model: provider.model })}
        </Text>
      )}
      <RunStatus work={work} />
      <RunFailure work={work} returnFocusToRun={returnFocusToRun} />
      <div>
        <Button
          ref={registerRun}
          variant={variant}
          alignment="start"
          aria-busy={pending}
          aria-disabled={runDisabled}
          onPress={runDisabled ? undefined : () => void work.run()}
        >
          {label}
        </Button>
        {work.cancel && (
          <Button
            ref={returnFocusToRun}
            variant="quiet"
            aria-disabled={pending}
            onPress={pending ? undefined : () => void work.cancel?.()}
          >
            {t("cancel")}
          </Button>
        )}
      </div>
    </>
  );
};
