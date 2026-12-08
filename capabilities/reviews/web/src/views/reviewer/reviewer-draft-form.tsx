import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import { RetainedDraftNotice } from "@merit/forms";
import type { ReviewerPage } from "@merit/reviews/api";
import type { ReviewerSubmissionProblem } from "@merit/reviews/domain";
import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";
import { FieldGroup } from "@merit/ui/field-group";
import { Reading } from "@merit/ui/layout";
import { MoneyField } from "@merit/ui/money-field";
import { Select } from "@merit/ui/select";
import { TextField } from "@merit/ui/text-field";

import { reconcileObservations } from "../../controllers/reviews/observations";
import { type ReviewerWork } from "./reviewer-feedback";
import styles from "./reviewer.module.css";

type Draft = NonNullable<ReviewerWork["draft"]>;

type Criteria = NonNullable<ReviewerPage["criteria"]>;

const fundingPositions = new Set(["Fund", "Fund with a condition"]);

const usePositions = () => {
  const { t } = useTranslation("reviewer");
  return [
    { id: "Fund", label: t("fund") },
    { id: "Fund with a condition", label: t("conditional") },
    { id: "Defer", label: t("defer") },
    { id: "Decline", label: t("declineFunding") },
  ] as const;
};

const problemMessage = {
  position: "positionRequired",
  amount: "amountRequired",
  reasoning: "reasoningRequired",
  note: "noteRequired",
  content: "contentInvalid",
} as const satisfies Record<ReviewerSubmissionProblem, string>;

export const ReviewerDraftForm = ({ work }: { work: ReviewerWork }) => {
  const { t } = useTranslation("reviewer");
  const { page, draft } = work;
  if (!draft) {
    return null;
  }

  const error = (problem: ReviewerSubmissionProblem) =>
    work.problems.includes(problem) ? t(problemMessage[problem]) : undefined;

  const update = (change: Partial<Draft>) => work.update({ ...draft, ...change });

  return (
    <>
      <FundingJudgment work={work} draft={draft} />
      <TextField
        label={t("reasoning")}
        description={draft.position === "Fund with a condition" ? t("conditionsHint") : undefined}
        isRequired
        isReadOnly={work.submissionPending}
        isInvalid={Boolean(error("reasoning"))}
        errorMessage={error("reasoning")}
        multiline
        rows={10}
        maxLength={20000}
        value={draft.reasoning}
        onChange={(reasoning) => update({ reasoning })}
      />
      <CriterionNotes work={work} draft={draft} criteria={page.criteria ?? []} />
      {page.assessment && (
        <TextField
          label={t("changeNote")}
          isReadOnly={work.submissionPending}
          isRequired
          isInvalid={Boolean(error("note"))}
          errorMessage={error("note")}
          multiline
          rows={3}
          maxLength={2000}
          value={draft.note}
          onChange={(note) => update({ note })}
        />
      )}
    </>
  );
};

/** Position and amount belong together: funding positions need an amount above zero. */
const FundingJudgment = ({ work, draft }: { work: ReviewerWork; draft: Draft }) => {
  const { t } = useTranslation("reviewer");
  const positions = usePositions();
  const positionError = work.problems.includes("position") ? t("positionRequired") : undefined;
  const amountError = work.problems.includes("amount") ? t("amountRequired") : undefined;
  return (
    <div className={styles.judgment}>
      <Select
        label={t("position")}
        isRequired
        isDisabled={work.submissionPending}
        isInvalid={Boolean(positionError)}
        errorMessage={positionError}
        selectedKey={draft.position}
        items={positions}
        onSelectionChange={(position) => {
          work.update({
            ...draft,
            position,
            amount: fundingPositions.has(position) ? draft.amount : null,
          });
        }}
      />
      {draft.position && fundingPositions.has(draft.position) && (
        <MoneyField
          label={t("amount")}
          isRequired
          isReadOnly={work.submissionPending}
          isInvalid={Boolean(amountError)}
          errorMessage={amountError}
          precisionMessage={t("amountFormat")}
          prefix={{ text: "€", label: t("euros") }}
          value={draft.amount ?? ""}
          onChange={(amount) => work.update({ ...draft, amount: amount || null })}
        />
      )}
    </div>
  );
};

/** Optional notes, each beside the criterion it addresses. */
const CriterionNotes = ({
  work,
  draft,
  criteria,
}: {
  work: ReviewerWork;
  draft: Draft;
  criteria: Criteria;
}) => {
  const { t } = useTranslation("reviewer");
  const observations = reconcileObservations(draft.observations, criteria);
  if (!observations.length) {
    return null;
  }

  const description = (note: (typeof observations)[number]) =>
    criteria.find((criterion) => criterion.title === note.criterion)?.description;

  return (
    <FieldGroup legend={t("observations")}>
      {observations.map((observation, index) => (
        <TextField
          key={observation.criterionId ?? `${observation.criterion}-${index}`}
          label={observation.criterion}
          description={description(observation)}
          isReadOnly={work.submissionPending}
          multiline
          rows={3}
          maxLength={5000}
          value={observation.text}
          onChange={(text) =>
            work.update({
              ...draft,
              observations: observations.map((note, position) =>
                position === index ? { ...note, text } : note,
              ),
            })
          }
        />
      ))}
    </FieldGroup>
  );
};

/** Recovery shows the exact writing, including values that cannot be submitted yet. */
const useDraftFields = (draft: Draft | undefined) => {
  const { t } = useTranslation("reviewer");
  const positions = usePositions();
  return draft
    ? [
        {
          label: t("position"),
          value: positions.find((position) => position.id === draft.position)?.label ?? "",
        },
        { label: t("amount"), value: draft.amount ?? "" },
        { label: t("reasoning"), value: draft.reasoning },
        ...draft.observations.map((observation) => ({
          label: observation.criterion,
          value: observation.text,
        })),
        ...(draft.note ? [{ label: t("amendmentNote"), value: draft.note }] : []),
      ]
    : [];
};

const DraftFields = ({ fields }: { fields: ReturnType<typeof useDraftFields> }) => (
  <DescriptionList>
    {fields.map((field, index) => (
      <DescriptionListItem key={index} label={field.label}>
        <Reading as="p">{field.value}</Reading>
      </DescriptionListItem>
    ))}
  </DescriptionList>
);

/** The notice can already be visible when Refresh removes the focused feedback control. */
export const useRetainedDraftFocus = (work: ReviewerWork, writing: boolean) => {
  const notice = useRef<HTMLElement>(null);
  const wasWriting = useRef(false);
  const completedRefresh = useRef(0);
  const [refreshAttempt, setRefreshAttempt] = useState(0);

  useLayoutEffect(() => {
    const closedEditor = wasWriting.current && !writing;
    const refreshed = completedRefresh.current !== refreshAttempt;
    wasWriting.current = writing;
    completedRefresh.current = refreshAttempt;
    if ((!closedEditor && !refreshed) || document.activeElement !== document.body) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        notice.current?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [refreshAttempt, writing]);

  const refresh = async () => {
    await work.refresh();
    setRefreshAttempt((attempt) => attempt + 1);
  };

  return { notice, refresh };
};

/** Retained after access ends so the reviewer can copy writing that never reached the server. */
export const RetainedDraft = ({
  work,
  heading,
  noticeRef,
}: {
  work: ReviewerWork;
  heading?: RefObject<HTMLHeadingElement | null>;
  noticeRef: RefObject<HTMLElement | null>;
}) => {
  const { t } = useTranslation("reviewer");
  const fields = useDraftFields(work.draft);
  if (work.canWrite || !work.dirty || !work.draft) {
    return null;
  }

  return (
    <RetainedDraftNotice
      ref={noticeRef}
      title={t("unsavedAssessment")}
      message={t("retainedDraft")}
      copyFailedLabel={t("copyFailed")}
      textToCopy={[
        work.page.assignment.applicationTitle,
        ...fields.map((field) => `${field.label}\n${field.value}`),
      ].join("\n\n")}
      isDisabled={work.busy}
      onDiscard={() => {
        work.discardRetainedDraft();
        heading?.current?.focus();
      }}
    >
      <DraftFields fields={fields} />
    </RetainedDraftNotice>
  );
};
