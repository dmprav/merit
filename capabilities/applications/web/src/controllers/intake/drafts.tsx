import { createRecordDrafts } from "@merit/drafts";

import type { IntakeDraft } from "./intake-state";
import { intakeStorage } from "./storage";

export const {
  DraftContext,
  useDraftStore: useIntakeDraftStore,
  useRecordDrafts: useIntakeDrafts,
} = createRecordDrafts<IntakeDraft>("applications", {
  version: 1,
  schema: intakeStorage,
});
