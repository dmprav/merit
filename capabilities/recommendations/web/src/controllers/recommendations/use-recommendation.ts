import { useState } from "react";

import type { MaterialVersion } from "@merit/applications/domain";
import type { Recommendation } from "@merit/recommendations/domain";

import type {
  RecommendationData,
  RecommendationDraft,
  RecommendationFailure,
} from "../../contracts/recommendations";
import { useRecommendationDrafts } from "./recommendation-drafts";

export type RecommendationConflict = "basis_changed" | "record_changed";

export const useRecommendation = (
  applicationKey: string,
  applicationVersion: MaterialVersion,
  data: RecommendationData,
) => {
  const { drafts, setDraft, ready } = useRecommendationDrafts();
  const [saved, setSaved] = useState(0);
  const draft = drafts[applicationKey];
  const baseline = {
    expectedRevision: data.revision,
    expectedApplicationVersion: applicationVersion,
  };
  const conflict: RecommendationConflict | null = draft
    ? draft.baseline.expectedApplicationVersion !== applicationVersion
      ? "basis_changed"
      : draft.mixedBasis || draft.baseline.expectedRevision !== data.revision
        ? "record_changed"
        : null
    : null;

  const save = async (value: Recommendation): Promise<RecommendationFailure | null> => {
    if (draft?.mixedBasis) {
      return { status: "conflict" };
    }
    try {
      const response = await data.save(value, draft?.baseline ?? baseline);
      if (response.status === "ok") {
        setSaved((count) => count + 1);
        return null;
      }
      return response;
    } catch {
      return { status: "unavailable" };
    }
  };

  return {
    ready,
    draft: draft?.value,
    conflict,
    saved,
    save,
    updateDraft: (value: RecommendationDraft | undefined, cleanClose?: boolean) =>
      setDraft(applicationKey, value, baseline, false, cleanClose),
    keepDraft: () => {
      if (draft && conflict) {
        setDraft(applicationKey, draft.value, baseline, true);
      }
    },
    loadLatest: (latest: RecommendationDraft) => setDraft(applicationKey, latest, baseline, true),
  };
};
