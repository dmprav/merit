import { createRecordDrafts } from "@merit/drafts";

import {
  intakeDraftChanged,
  type IntakeDraft,
  type IntakeSection,
  type SectionDraft,
} from "./intake-state";
import { intakeStorage } from "./storage";

export const {
  DraftContext,
  useDraftStore: useIntakeDraftStore,
  useRecordDrafts: useIntakeDrafts,
} = createRecordDrafts<IntakeDraft>("applications", {
  version: 1,
  schema: intakeStorage,
});

export const revisionSections = ["title", "metadata", "content"] as const;

export const intakeEditorDrafts = (
  { drafts, setDraft }: ReturnType<typeof useIntakeDrafts>,
  draftKey: string,
) => {
  const key = (target: IntakeDraft["section"]) => `${draftKey}:${target}`;

  const draftFor = (target: IntakeSection) => drafts[key(target)];

  const legacyReasonKey = key("reason");

  const reasonKey = (target: IntakeSection) => `${legacyReasonKey}:${target}`;

  // Existing shared drafts remain available to revision editors until saved or claimed by one.
  const reasonSource = (target: IntakeSection) => {
    if (target === "details") {
      return undefined;
    }
    const scoped = reasonKey(target);
    return drafts[scoped] ? scoped : legacyReasonKey;
  };

  const reasonFor = (target: IntakeSection) => {
    const source = reasonSource(target);
    return source ? drafts[source] : undefined;
  };

  const clearReason = (target: IntakeSection) => {
    const source = reasonSource(target);
    if (source && drafts[source]) {
      setDraft(source, undefined);
    }
  };

  const setReason = (target: IntakeSection, reason: SectionDraft<"reason">) => {
    const source = reasonSource(target);
    if (!source) {
      return;
    }
    setDraft(reasonKey(target), reason);
    if (source === legacyReasonKey) {
      clearReason(target);
    }
  };

  const clearRevisionDrafts = () => {
    for (const target of revisionSections) {
      setDraft(key(target), undefined);
      setDraft(reasonKey(target), undefined);
    }
    setDraft(legacyReasonKey, undefined);
  };

  return {
    draftFor,
    reasonFor,
    setReason,
    clearReason,
    clearRevisionDrafts,
    clearDraft: (target: IntakeDraft["section"]) => setDraft(key(target), undefined),
    updateDraft: (next: IntakeDraft) => setDraft(key(next.section), next),
    changed: (target: IntakeSection) =>
      intakeDraftChanged(draftFor(target)) ||
      intakeDraftChanged(drafts[reasonKey(target)]) ||
      (target === "metadata" && intakeDraftChanged(drafts[legacyReasonKey])),
  };
};
