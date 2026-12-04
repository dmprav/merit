import { useEffect, useEffectEvent, useState, type RefObject } from "react";

import { sameDraftValue } from "@merit/drafts";
import { decodeMoney, toDecimal, type MoneyData } from "@merit/money";
import { type ReviewerPage } from "@merit/reviews/api";
import { assessmentAmountEntrySchema, reviewerSubmissionProblems } from "@merit/reviews/domain";

import type { ReviewerData } from "../../contracts/reviewer";
import type { Draft, ReviewerSession } from "./use-reviewer-assignment";

export type SaveCommand = Parameters<ReviewerData["save"]>[0];

const matchesSubmittedAmount = (text: string | null, amount: MoneyData | null) => {
  const parsed = assessmentAmountEntrySchema.safeParse(text);
  return parsed.success && parsed.data?.minorUnits === amount?.minorUnits;
};

/** Whether the working draft departs from the latest submitted assessment. */
const differsFromSubmitted = (page: ReviewerPage, content: Draft | undefined) => {
  const submitted = page.assessment?.versions.at(-1)?.content;
  return Boolean(
    submitted &&
    content &&
    (content.note ||
      content.reasoning !== submitted.reasoning ||
      content.position !== submitted.position ||
      !matchesSubmittedAmount(content.amount, submitted.amount) ||
      !sameDraftValue(content.observations, submitted.observations)),
  );
};

/** The submitted content as a draft with no amendment note. */
const submittedDraft = (page: ReviewerPage): Draft | undefined => {
  const submitted = page.assessment?.versions.at(-1)?.content;
  return (
    submitted && {
      position: submitted.position,
      amount: submitted.amount && toDecimal(decodeMoney(submitted.amount)),
      reasoning: submitted.reasoning,
      observations: submitted.observations,
      note: "",
    }
  );
};

/** Local submission checks and whether the amendment editor is open. */
export const useSubmissionWork = (
  page: ReviewerPage,
  draft: Draft | undefined,
  latestDraft: RefObject<Draft | undefined>,
  update: (value: Draft | undefined) => void,
  session?: ReviewerSession,
) => {
  // Returning to the page opens the reading view; unfinished amendments are resumed explicitly.
  const [amending, setAmending] = useState(session?.amending ?? false);
  const [attempted, setAttempted] = useState(session?.attempted ?? false);
  const amendment = Boolean(page.assessment);

  const leaveAmendment = () => {
    setAttempted(false);
    setAmending(false);
  };

  return {
    amending,
    setAmending,
    problems: attempted && draft ? reviewerSubmissionProblems(draft, amendment) : [],
    amendmentDraft: differsFromSubmitted(page, draft),
    /** Whether the latest draft can be sent; otherwise its problems appear beside fields. */
    check: () => {
      const current = latestDraft.current;
      const ready = !current || !reviewerSubmissionProblems(current, amendment).length;
      setAttempted(!ready);
      return ready;
    },
    startAmendment: () => setAmending(true),
    closeAmendment: leaveAmendment,
    /** Returns the working draft to the submitted assessment; autosave records it. */
    discardAmendment: () => {
      leaveAmendment();
      update(submittedDraft(page));
    },
  };
};

export const useAutosave = (
  enabled: boolean,
  draft: Draft | undefined,
  save: () => Promise<unknown>,
) => {
  const autosave = useEffectEvent(() => void save());
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const timer = setTimeout(autosave, 700);
    return () => clearTimeout(timer);
  }, [enabled, draft]);
};

export const useDraftSafety = (warn: boolean, onDirtyChange?: (dirty: boolean) => void) => {
  useEffect(() => {
    onDirtyChange?.(warn);
  }, [warn, onDirtyChange]);
  useEffect(() => {
    if (!warn) {
      return;
    }

    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };

    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [warn]);
};

export const draftSaveCommand = (
  pending: SaveCommand | null,
  assignmentId: string,
  draft: Draft,
  revision: number,
  reviewedRevision?: number,
): SaveCommand => {
  if (
    pending &&
    (reviewedRevision === undefined ||
      (pending.expectedDraftRevision === reviewedRevision && sameDraftValue(pending.draft, draft)))
  ) {
    return pending;
  }
  return {
    assignmentId,
    commandId: crypto.randomUUID(),
    expectedDraftRevision: reviewedRevision ?? revision,
    draft,
  };
};
