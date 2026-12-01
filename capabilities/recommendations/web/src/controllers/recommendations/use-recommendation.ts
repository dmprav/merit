import { useState } from "react";

import type { MaterialVersion } from "@merit/applications/domain";
import type { Recommendation } from "@merit/recommendations/domain";

import type {
  RecommendationData,
  RecommendationDraft,
  RecommendationFailure,
} from "../../contracts/recommendations";
import { useRecommendationDrafts } from "./recommendation-drafts";

export type RecommendationConflict =
  | { kind: "basis_changed" | "record_changed"; revision: string }
  | { kind: "refresh_required"; revision: string; retry: () => Promise<void>; refreshing: boolean };

export const useRecommendation = (
  applicationKey: string,
  applicationVersion: MaterialVersion,
  data: RecommendationData,
) => {
  const { drafts, setDraft, ready } = useRecommendationDrafts();
  const [saved, setSaved] = useState(0);
  const [rejected, setRejected] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const draft = drafts[applicationKey];
  const baseline = {
    expectedRevision: data.revision,
    expectedApplicationVersion: applicationVersion,
  };
  const kind = draft
    ? draft.baseline.expectedApplicationVersion !== applicationVersion
      ? "basis_changed"
      : draft.mixedBasis || draft.baseline.expectedRevision !== data.revision
        ? "record_changed"
        : null
    : null;

  const revision = applicationKey + ":" + data.revision + ":" + applicationVersion;

  const retryRefresh = async () => {
    setRefreshing(true);
    // A failed read leaves the rejected revision blocked and the draft available.
    await data.refresh().catch(() => undefined);
    setRefreshing(false);
  };

  const conflict: RecommendationConflict | null =
    draft && rejected === revision
      ? { kind: "refresh_required", revision, retry: retryRefresh, refreshing }
      : kind
        ? { kind, revision }
        : null;

  const save = async (value: Recommendation): Promise<RecommendationFailure | null> => {
    if (conflict?.kind === "refresh_required") {
      return { status: "conflict" };
    }
    try {
      const response = await data.save(value, baseline);
      if (response.status === "ok") {
        setSaved((count) => count + 1);
        return null;
      }
      if (response.status === "conflict") {
        await retryRefresh();
        setRejected(revision);
      } else if (
        response.status === "not_found" ||
        response.status === "signed_out" ||
        (response.status === "invalid" &&
          (response.error === "round_ended" ||
            response.error === "application_withdrawn" ||
            response.error === "application_not_found"))
      ) {
        // A fresh read can replace the cached page with its current access or lifecycle state.
        await data.refresh().catch(() => undefined);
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
    updateDraft: (value: RecommendationDraft | undefined, pristine?: boolean) => {
      if (value === undefined) {
        setRejected(null);
      }
      setDraft(applicationKey, value, baseline, false, pristine);
    },
  };
};
