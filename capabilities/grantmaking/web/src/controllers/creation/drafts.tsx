import { createRecordDrafts } from "@merit/drafts";

import type { CreationDraft } from "../../contracts/creation";
import { creationStorage } from "./storage";

export const {
  DraftContext,
  useDraftStore: useCreationDraftStore,
  useRecordDrafts: useCreationDrafts,
} = createRecordDrafts<CreationDraft>("creations", {
  version: 1,
  schema: creationStorage,
});
