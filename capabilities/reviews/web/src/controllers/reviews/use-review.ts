import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

import { sameDraftValue } from "@merit/drafts";
import { useWorkflowRefresh } from "@merit/query/refresh";
import type { AssessmentInput, ReviewChange } from "@merit/reviews/domain";

import type {
  ReviewProps,
  ReviewData,
  ReviewProblem,
  ReviewRequest,
  ReviewBaseline,
} from "../../contracts/reviews";
import {
  reviewDraftOpening,
  useReviewDrafts,
  type ReviewDraft,
  type ReviewFormValues,
} from "./drafts";
import { reviewCommand, reviewerAuthoredContacts } from "./review-command";
import { valuesFromContent } from "./values";

const applicationVersionsForReview = (
  application: ReviewProps["application"],
  availableVersions: readonly ReviewBaseline["applicationVersion"][],
) => {
  const versions = new Set([application.version, ...availableVersions]);
  for (const assessment of application.reviews.assessments) {
    for (const version of assessment.versions) {
      if (version.content.applicationVersion) {
        versions.add(version.content.applicationVersion);
      }
    }
  }

  return versions;
};

const recordTarget = (state: ReviewProps["application"]["reviews"], contactId: string) => ({
  request: state.requests.find(
    (item) => item.contactId === contactId && item.status === "outstanding",
  ),
  previousId: state.assessments.findLast((item) => item.contactId === contactId)?.id ?? null,
});

const hasTargetReviewConflict = (
  draft: ReviewDraft,
  state: ReviewProps["application"]["reviews"],
): boolean => {
  if (draft.mode === "edit") {
    const target = state.assessments.find((item) => item.id === draft.id);
    if (!target) {
      return true;
    }
    if (draft.assessmentVersion !== undefined) {
      return target.versions.length !== draft.assessmentVersion;
    }
    return draft.revision !== state.revision;
  }

  if (!draft.values.contactId || draft.revision >= state.revision) {
    return false;
  }
  const { request, previousId } = recordTarget(state, draft.values.contactId);
  // An absent previousId identifies a legacy draft with no contact baseline.
  return (request?.id ?? null) !== (draft.requestId ?? null) || previousId !== draft.previousId;
};

export const useReview = ({
  application,
  round,
  availableApplicationVersions = [],
  data,
}: ReviewProps & { data: ReviewData }) => {
  const { save, refresh, refreshError, refreshing, awaitingCurrent, saved, saving } = useReviewSave(
    application,
    round,
    data,
  );

  const [replacementId, setReplacementId] = useState<string | null>(null);
  const { reviews: state, version: applicationVersion } = application;
  const criteriaVersion = round.criteriaVersion;
  const pending = state.requests.filter((request) => request.status === "outstanding");

  const currentBaseline = { revision: state.revision, applicationVersion, criteriaVersion };

  const { draft, setError, setRefusedSave, ...editor } = useReviewEditing(
    application,
    criteriaVersion,
    data.draftKey,
  );
  const conflict = Boolean(draft && hasTargetReviewConflict(draft, state));
  const target =
    draft?.mode === "edit" ? state.assessments.find((item) => item.id === draft.id) : undefined;
  const missingTarget =
    draft?.mode === "edit" &&
    (!target || Boolean(target.authorUserId) || target.contactId !== draft.values.contactId);
  const contactId = draft?.values.contactId;
  const conflictIdentity = target
    ? `${target.id}:${target.versions.length}`
    : `${contactId}:${pending.find((item) => item.contactId === contactId)?.id ?? ""}:${state.assessments.findLast((item) => item.contactId === contactId)?.id ?? ""}`;

  const saveDraft = async (values: ReviewFormValues): Promise<ReviewProblem | null> => {
    if (!draft || missingTarget || awaitingCurrent || refreshing) {
      return { status: "conflict" };
    }

    const reviewed =
      conflict && target ? { ...draft, assessmentVersion: target.versions.length } : draft;
    const { change } = reviewCommand(reviewed, values, state);
    const failure = await save(change, currentBaseline);
    setRefusedSave((previous) => (failure?.status === "conflict" ? previous + 1 : 0));
    if (!failure) {
      editor.discard();
    }

    return failure;
  };

  return {
    draft,
    ...editor,
    replacementId,
    replaceRequest: (id: string) => setReplacementId(id),
    closeReplacement: () => setReplacementId(null),
    refreshError,
    refreshing,
    refresh: () => refresh(refreshError ?? "read"),
    saved,
    state,
    pending,
    reviewerAuthoredContactIds: reviewerAuthoredContacts(state),
    versions: applicationVersionsForReview(application, availableApplicationVersions),
    conflict,
    conflictIdentity,
    missingTarget,
    awaitingCurrent,
    saving,
    beginRequest: (replacesId: string | null = null): ReviewRequest => {
      return (contactId, id) =>
        save({ action: "request", id, contactId, replacesId }, currentBaseline);
    },
    requestFollowUp: (contactId: string) =>
      save({ action: "request", id: crypto.randomUUID(), contactId, replacesId: null }).then(
        setError,
      ),
    cancelRequest: async (id: string) => {
      const failure = await save({ action: "cancel", id });
      setError(failure);
      return failure;
    },
    saveDraft,
  };
};

const useReviewSave = (
  application: ReviewProps["application"],
  round: ReviewProps["round"],
  data: ReviewData,
) => {
  const mutation = useMutation({
    mutationFn: ({
      change,
      baseline,
    }: {
      change: ReviewChange;
      baseline: Parameters<ReviewData["save"]>[1];
    }) => data.save(change, baseline),
  });

  const [awaitingCurrent, setAwaitingCurrent] = useState(false);
  const { refresh, refreshError, refreshing } = useWorkflowRefresh(async () => {
    await data.refresh();
    setAwaitingCurrent(false);
  });
  const [saved, setSaved] = useState(0);

  const state = application.reviews;
  const criteriaVersion = round.criteriaVersion;

  const save = async (
    change: ReviewChange,
    baseline?: ReviewBaseline,
  ): Promise<ReviewProblem | null> => {
    if (awaitingCurrent) {
      return { status: change.action === "request" ? "request_conflict" : "conflict" };
    }
    const expected = baseline ?? {
      revision: state.revision,
      applicationVersion: application.version,
      criteriaVersion,
    };

    try {
      const response = await mutation.mutateAsync({
        change,
        baseline: expected,
      });
      if (response.status !== "ok") {
        if (response.status === "conflict") {
          setAwaitingCurrent(true);
          await refresh("read");
          return { status: change.action === "request" ? "request_conflict" : "conflict" };
        }

        return response;
      }

      setSaved((value) => value + 1);
      await refresh("saved");
      return null;
    } catch {
      return { status: "unavailable" };
    }
  };

  return {
    save,
    refresh,
    refreshError,
    refreshing,
    saved,
    awaitingCurrent,
    saving: mutation.isPending || refreshing,
  };
};

type ReviewOpening = {
  mode: ReviewDraft["mode"];
  contactId: string;
  id: string;
};

const newReviewDraft = (
  application: ReviewProps["application"],
  criteriaVersion: ReviewBaseline["criteriaVersion"],
  { mode, contactId, id }: ReviewOpening,
): ReviewDraft => {
  const assessment = application.reviews.assessments.find((item) => item.id === id);
  const { request, previousId } = recordTarget(application.reviews, contactId);
  const content: AssessmentInput = assessment?.versions.at(-1)?.content ?? {
    applicationVersion: request?.applicationVersion ?? null,
    criteriaVersion: request?.criteriaVersion ?? null,
    date: null,
    position: null,
    amount: null,
    reasoning: "",
    observations: (request?.criteria ?? []).map((item) => ({
      criterionId: item.id,
      criterion: item.title,
      text: "",
    })),
  };

  return {
    mode,
    id,
    revision: application.reviews.revision,
    applicationVersion: application.version,
    criteriaVersion,
    ...(mode === "edit" && assessment ? { assessmentVersion: assessment.versions.length } : {}),
    ...(mode === "record" && contactId ? { requestId: request?.id ?? null, previousId } : {}),
    openingContactId: contactId,
    values: valuesFromContent(content, contactId),
  };
};

const useDeferredReviewOpening = ({
  ready,
  editing,
  hasChangedDraft,
  initialize,
}: {
  ready: boolean;
  editing: boolean;
  hasChangedDraft: boolean;
  initialize: (request: ReviewOpening) => void;
}) => {
  const [opening, setOpening] = useState<ReviewOpening | null>(null);
  useEffect(() => {
    if (ready && opening && editing) {
      if (!hasChangedDraft) {
        initialize(opening);
      }
      setOpening(null);
    }
  }, [ready, opening, editing, hasChangedDraft, initialize]);
  return [opening, setOpening] as const;
};

/** The record identity confirms creation even if its response never reached this editor. */
const recoveredReviewDraft = (
  draft: ReviewDraft | undefined,
  assessments: ReviewProps["application"]["reviews"]["assessments"],
): ReviewDraft | undefined => {
  if (draft?.mode === "record" && assessments.some((item) => item.id === draft.id)) {
    return { ...draft, mode: "edit", assessmentVersion: 1 };
  }
  return draft;
};

const reviewDraftWithValues = (
  draft: ReviewDraft,
  values: ReviewFormValues,
  state: ReviewProps["application"]["reviews"],
) => {
  if (draft.mode === "record" && values.contactId !== draft.values.contactId) {
    const { request, previousId } = recordTarget(state, values.contactId);
    return {
      ...draft,
      revision: state.revision,
      requestId: request?.id ?? null,
      previousId,
      values,
    };
  }
  return { ...draft, values };
};

const useReviewEditing = (
  application: ReviewProps["application"],
  criteriaVersion: ReviewBaseline["criteriaVersion"],
  key: string,
) => {
  const { drafts: reviewEdits, setDraft: setReviewEdit, ready } = useReviewDrafts();
  const draft = recoveredReviewDraft(reviewEdits[key], application.reviews.assessments);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<ReviewProblem | null>(null);
  const [refusedSave, setRefusedSave] = useState(0);
  const hasChangedDraft =
    draft !== undefined &&
    !sameDraftValue(draft, {
      ...newReviewDraft(application, criteriaVersion, reviewDraftOpening(draft)),
      openingContactId: draft.openingContactId,
    });

  const initialize = useCallback(
    (request: ReviewOpening) => {
      setReviewEdit(key, newReviewDraft(application, criteriaVersion, request), true);
    },
    [application, criteriaVersion, key, setReviewEdit],
  );
  const [opening, setOpening] = useDeferredReviewOpening({
    ready,
    editing,
    hasChangedDraft,
    initialize,
  });

  const start = (mode: ReviewDraft["mode"], contactId = "", id: string = crypto.randomUUID()) => {
    setEditing(true);
    setError(null);
    setRefusedSave(0);
    const request = { mode, contactId, id };
    if (!ready) {
      setOpening(request);
    } else {
      initialize(request);
    }
  };

  const discard = () => {
    setReviewEdit(key, undefined);
    setEditing(false);
    setRefusedSave(0);
  };

  const close = () => {
    setOpening(null);
    if (draft && !hasChangedDraft) {
      setReviewEdit(key, undefined, true);
    }
    setEditing(false);
    setRefusedSave(0);
  };

  return {
    draft,
    hasChangedDraft,
    ready,
    mode: draft?.mode ?? opening?.mode,
    editing,
    error,
    setError,
    refusedSave,
    setRefusedSave,
    start,
    discard,
    close,
    resume: () => setEditing(true),
    updateValues: (values: ReviewFormValues) => {
      if (draft) {
        setReviewEdit(key, reviewDraftWithValues(draft, values, application.reviews));
      }
    },
  };
};
