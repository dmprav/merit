import { createRecordDrafts } from "@merit/drafts";

import type { PreparationDraft } from "./preparation-state";
import { preparationStorage } from "./storage";

export const {
  DraftContext,
  useDraftStore: usePreparationDraftStore,
  useRecordDrafts: usePreparationDrafts,
} = createRecordDrafts<PreparationDraft>("rounds", {
  version: 1,
  schema: preparationStorage,
  syncFields: true,
});
