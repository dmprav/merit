import { useState } from "react";

import type { DecisionInput } from "@merit/decisions/domain";

import type { DecisionData, DecisionDraft, DecisionFailure } from "../../contracts/decisions";
import { useDecisionDrafts } from "./decision-drafts";

export type DecisionConflict =
  | { kind: "record_changed"; revision: string }
  | { kind: "refresh_required"; revision: string; retry: () => Promise<void>; refreshing: boolean };

export const useDecision = (applicationKey: string, data: DecisionData) => {
  const { drafts, setDraft, ready } = useDecisionDrafts();
  const [saved, setSaved] = useState(0);
  const [unchanged, setUnchanged] = useState(0);
  const [rejected, setRejected] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const draft = drafts[applicationKey];
  const baseline = { expectedRevision: data.revision };
  const serverConflict = draft
    ? draft.mixedBasis || draft.baseline.expectedRevision !== data.revision
    : false;
  const kind = serverConflict ? "record_changed" : null;

  const revision = applicationKey + ":" + data.revision;

  const retryRefresh = async () => {
    setRefreshing(true);
    // A failed read leaves the rejected revision blocked and the draft available.
    await data.refresh().catch(() => undefined);
    setRefreshing(false);
  };

  const conflict: DecisionConflict | null =
    draft && rejected === revision
      ? { kind: "refresh_required", revision, retry: retryRefresh, refreshing }
      : kind
        ? { kind, revision }
        : null;

  const save = async (value: DecisionInput): Promise<DecisionFailure | null> => {
    if (conflict?.kind === "refresh_required") {
      return { status: "conflict" };
    }
    try {
      const response = await data.save(value, baseline);
      if (response.status === "ok") {
        // Saving what is already recorded adds no version, so it is not reported as a record.
        (response.recorded ? setSaved : setUnchanged)((count) => count + 1);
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
    unchanged,
    save,
    updateDraft: (value: DecisionDraft | undefined, pristine?: boolean) => {
      if (value === undefined) {
        setRejected(null);
      }
      setDraft(applicationKey, value, baseline, false, pristine);
    },
  };
};
