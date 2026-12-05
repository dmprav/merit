import { createRecordDrafts, sameDraftValue } from "@merit/drafts";

import type { PreparationDraft, PreparationSection } from "./preparation-state";
import { preparationStorage } from "./storage";
import type { PreparationProblem } from "./use-round-deletion";

export const {
  DraftContext,
  useDraftStore: usePreparationDraftStore,
  useRecordDrafts: usePreparationDrafts,
} = createRecordDrafts<PreparationDraft>("rounds", {
  version: 1,
  schema: preparationStorage,
  syncFields: true,
});

type SetDraft = ReturnType<typeof usePreparationDrafts>["setDraft"];

export type PreparationSaveMode = "form" | "quick" | "undo";

export const isPreparationEnded = (problem: PreparationProblem | null) =>
  problem?.status === "invalid" && problem.error === "round_ended";

export const keepFailedPreparationDraft = (
  {
    problem,
    mode,
    current,
    beforeSave,
  }: {
    problem: PreparationProblem | null;
    mode: PreparationSaveMode;
    current: PreparationDraft;
    beforeSave: PreparationDraft | undefined;
  },
  saveDraft: (update: (latest: PreparationDraft | undefined) => PreparationDraft) => void,
) => {
  if (problem && mode === "form") {
    saveDraft((latest) => latest ?? current);
  } else if (mode === "quick" && isPreparationEnded(problem)) {
    saveDraft((latest) => (!latest || sameDraftValue(latest, beforeSave) ? current : latest));
  }
};

export const clearPreparationDrafts = (
  setDraft: SetDraft,
  key: (section: PreparationSection) => string,
) => {
  for (const section of [
    "title",
    "purpose",
    "meetingDate",
    "criteria",
    "budget",
    "manager",
  ] as const) {
    setDraft(key(section), undefined);
  }
};
