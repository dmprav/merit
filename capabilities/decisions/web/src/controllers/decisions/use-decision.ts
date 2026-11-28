import { useState } from "react";

import type { DecisionInput } from "@merit/decisions/domain";

import type { DecisionData, DecisionDraft, DecisionFailure } from "../../contracts/decisions";
import { useDecisionDrafts } from "./decision-drafts";

export type DecisionConflict = "record_changed";

export const useDecision = (applicationKey: string, data: DecisionData) => {
  const { drafts, setDraft, ready } = useDecisionDrafts();
  const [saved, setSaved] = useState(0);
  const [unchanged, setUnchanged] = useState(0);
  const draft = drafts[applicationKey];
  const baseline = { expectedRevision: data.revision };
  const serverConflict = draft
    ? draft.mixedBasis || draft.baseline.expectedRevision !== data.revision
    : false;
  const conflict: DecisionConflict | null = serverConflict ? "record_changed" : null;

  const save = async (value: DecisionInput): Promise<DecisionFailure | null> => {
    if (draft?.mixedBasis) {
      return { status: "conflict" };
    }
    try {
      const response = await data.save(value, draft?.baseline ?? baseline);
      if (response.status === "ok") {
        // Saving what is already recorded adds no version, so it is not reported as a record.
        (response.recorded ? setSaved : setUnchanged)((count) => count + 1);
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
    unchanged,
    save,
    updateDraft: (value: DecisionDraft | undefined, cleanClose?: boolean) =>
      setDraft(applicationKey, value, baseline, false, cleanClose),
    keepDraft: () => {
      if (draft && conflict) {
        setDraft(applicationKey, draft.value, baseline, true);
      }
    },
    loadLatest: (latest: DecisionDraft) => setDraft(applicationKey, latest, baseline, true),
  };
};
