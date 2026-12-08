import { useLayoutEffect, useState, type useRef } from "react";

import {
  canEditIntakeContent,
  isWithdrawn,
  canStartIntakeRevision,
  missingIntakeFields,
  intakeContent,
  type IntakeApplication,
  type IntakeChange,
} from "@merit/applications/domain";

import type { CurrentIntake, IntakeActivity, IntakeData } from "../../contracts/intake";
import { intakeEditorDrafts, revisionSections, useIntakeDrafts } from "./drafts";
import {
  intakeSnapshot,
  intakeDraftCommand,
  intakeDraftConflict,
  intakeRenameCommand,
  intakeMenuActions,
  intakeConfirmationChange,
  intakeDraftChanged,
  buildIntakeDraft,
  newIntakeDraft,
  type IntakeConfirmation,
  type IntakeConfirmationValues,
  type IntakeDraft,
  type IntakeSection,
} from "./intake-state";
import { useIntakeConfirmation } from "./use-intake-confirmation";
import { useIntakeSave } from "./use-intake-save";

type UseApplicationIntakeOptions = {
  activity: IntakeActivity;
  application: IntakeApplication;
  data: IntakeData;
  onDeleted: () => Promise<void>;
};

export const useApplicationIntake = ({
  application,
  activity,
  data,
  onDeleted,
}: UseApplicationIntakeOptions) => {
  const dialog = useIntakeConfirmation(application, data.state, activity);
  const { confirmation, setConfirmation, openings } = dialog;
  const saving = useIntakeSave(data, onDeleted, () => setConfirmation(null));
  const editing = useIntakeEditing(application, data, saving.busy);
  const actions = intakeActions({ application, data, editing, saving, dialog });
  const intake = data.state;
  const changed = confirmation && confirmation.revision !== intake.revision;
  const decisions = intake.decisions ?? { hasDecision: false, hasCommitment: false };
  return {
    editor: {
      ready: editing.ready,
      pdfUpload: data.pdfUpload,
      application,
      workspaceSlug: data.workspaceSlug,
      section: editing.section,
      draft: editing.draft,
      workingRevision: intake.workingRevision,
      awaitingTitleCorrection: editing.awaitingTitleCorrection,
      pending: saving.pending,
      reason: editing.reason,
      conflictRevision: editing.conflict ? intake.revision : undefined,
      needsRefresh: saving.needsRefresh,
      refresh: saving.refreshCurrent,
      discard: editing.discard,
      updateDraft: editing.updateDraft,
      changeReason: editing.changeReason,
      saveDraft: actions.saveDraft,
    },
    ready: editing.ready,
    revision: intake.revision,
    application,
    withdrawn: isWithdrawn(application),
    outstandingReviews: activity.outstandingReviews,
    hasCommitment: decisions.hasCommitment,
    metadataEditing: intakeMetadataEditing(application, data, editing.section, editing.changed),
    workingRevision: intake.workingRevision,
    canStartRevision: canStartIntakeRevision(application, intake.workingRevision),
    missingFields: missingIntakeFields(intakeContent(application)),
    menuActions: intakeMenuActions(application, intake.workingRevision, editing.changed("title"), {
      ...activity,
      ...decisions,
    }).filter((action) => editing.ready || (action !== "delete" && action !== "discard_revision")),
    canOpen: editing.canOpen,
    section: editing.section,
    preparing: editing.preparing,
    pending: saving.pending,
    unsavedContent: editing.unsavedContent,
    confirmation: confirmation?.action ?? null,
    confirmationKey: openings,
    setConfirmation: (action: IntakeConfirmation | null) => {
      if (!saving.busy.current) {
        saving.setError(null);
        setConfirmation(action);
      }
    },
    error:
      saving.error ?? (changed || dialog.needsRefresh ? { status: "conflict" as const } : null),
    refreshError: saving.refreshError,
    needsRefresh: saving.needsRefresh || dialog.needsRefresh,
    refreshing: saving.refreshing,
    saved: saving.saved,
    changed: editing.changed,
    open: editing.open,
    close: editing.close,
    rename: actions.rename,
    startRevision: () => actions.act({ action: "start_revision", kind: "revision" }),
    startCorrection: () => actions.act({ action: "start_revision", kind: "correction" }),
    markReady: () => actions.act({ action: "mark_ready" }),
    publishRevision: () => actions.act({ action: "publish_revision" }),
    confirm: actions.confirm,
    refresh: () =>
      saving.refreshAfterSave(saving.refreshError ?? (saving.needsRefresh ? "read" : "saved")),
  };
};

const intakeMetadataEditing = (
  application: IntakeApplication,
  data: IntakeData,
  section: IntakeSection | null,
  changed: (target: IntakeSection) => boolean,
) => {
  if (isWithdrawn(application)) {
    return { kind: "read" } as const;
  }
  // A changed metadata draft keeps its editor pencil so the retained-draft notice stays reachable.
  if (
    canEditIntakeContent(application, data.state.workingRevision) ||
    section === "metadata" ||
    changed("metadata")
  ) {
    return { kind: "intake" } as const;
  }
  return data.selectContact
    ? {
        kind: "contact" as const,
        data: {
          workspaceSlug: data.workspaceSlug,
          selectContact: data.selectContact,
          refresh: data.refresh,
          refreshCurrent: data.refreshCurrent,
        },
        revision: data.state.revision,
        publicId: data.publicId,
      }
    : { kind: "read" as const };
};

const useIntakeEditing = (
  application: IntakeApplication,
  data: IntakeData,
  busy: ReturnType<typeof useRef<boolean>>,
) => {
  const intake = data.state;
  const store = useIntakeDrafts();
  const { setDraft, ready } = store;
  const [section, setSection] = useState<IntakeSection | null>(null);
  const [correctionRevision, recordTitleCorrection] = useState<number>();
  const latest = intakeSnapshot(application, intake.workingRevision);
  const drafts = intakeEditorDrafts(store, data.draftKey);
  const draft = section ? drafts.draftFor(section) : undefined;
  const reasonDraft = section ? drafts.reasonFor(section) : undefined;
  const basis = { draft, reasonDraft, latest };
  const awaitingTitleCorrection =
    section === "title" && intake.revision < (correctionRevision ?? 0);
  const contentEditable = canEditIntakeContent(application, intake.workingRevision);
  useLayoutEffect(() => {
    if (ready && section && !draft) {
      setDraft(
        `${data.draftKey}:${section}`,
        buildIntakeDraft(section, latest, intake.revision),
        true,
      );
    }
  }, [ready, section, draft, setDraft, data.draftKey, latest, intake.revision]);

  const finish = (discard: boolean) => {
    if (section) {
      if (discard || (draft && !intakeDraftChanged(draft))) {
        drafts.clearDraft(section);
      }
      if (discard || (reasonDraft && !intakeDraftChanged(reasonDraft))) {
        drafts.clearReason(section);
      }
    }
    setSection(null);
  };

  const changeReason = (value: string) => {
    if (!section) {
      return;
    }
    drafts.setReason(section, {
      ...(reasonDraft?.section === "reason"
        ? reasonDraft
        : newIntakeDraft("reason", latest, intake.revision)),
      value: { reason: value },
    });
  };

  return {
    ready,
    // A withdrawn case exposes changed writing for copy or discard.
    section:
      isWithdrawn(application) && !intakeDraftChanged(draft) && !intakeDraftChanged(reasonDraft)
        ? null
        : section,
    setSection,
    recordTitleCorrection,
    awaitingTitleCorrection,
    conflict: !awaitingTitleCorrection && intakeDraftConflict(basis, intake),
    ...basis,
    reason: reasonDraft?.section === "reason" ? reasonDraft.value.reason : latest.reason,
    discard: () => finish(true),
    updateDraft: drafts.updateDraft,
    changeReason,
    canOpen: (target: IntakeSection) =>
      !isWithdrawn(application) &&
      section !== target &&
      (target === "details" || drafts.changed(target) || contentEditable),
    preparing: application.intakeStatus === "in_preparation",
    unsavedContent: revisionSections.some(drafts.changed),
    changed: drafts.changed,
    open: (next: IntakeSection) => {
      if (!busy.current) {
        setSection(next);
      }
    },
    close: () => finish(false),
    drafts,
  };
};

type IntakeActionsOptions = {
  application: IntakeApplication;
  data: IntakeData;
  editing: ReturnType<typeof useIntakeEditing>;
  saving: ReturnType<typeof useIntakeSave>;
  dialog: ReturnType<typeof useIntakeConfirmation>;
};

const intakeActions = ({ application, data, editing, saving, dialog }: IntakeActionsOptions) => {
  const intake = data.state;
  const { confirmation, setConfirmation } = dialog;
  const { reasonDraft, drafts, setSection } = editing;
  const { save, setError } = saving;

  const saveDraft = async (next: IntakeDraft, replaceRevision?: number) => {
    const prepare = (current: CurrentIntake) =>
      intakeDraftCommand(next, current, reasonDraft, replaceRevision);

    const command = prepare({ application, state: intake });
    if (command.status !== "ok") {
      return command;
    }

    return save(
      command.change,
      command.revision,
      () => {
        drafts.clearDraft(next.section);
        if (next.section !== "reason") {
          drafts.clearReason(next.section);
        }
        setSection(null);
      },
      replaceRevision === undefined ? prepare : undefined,
    );
  };

  const act = async (change: IntakeChange) => {
    if (
      (change.action === "mark_ready" || change.action === "publish_revision") &&
      (!editing.ready || editing.unsavedContent)
    ) {
      return { status: "busy" } as const;
    }
    const failure = await save(change);
    setError(failure);
    return failure;
  };

  const confirm = async (values?: IntakeConfirmationValues) => {
    if (!confirmation) {
      return;
    }
    if (saving.needsRefresh || dialog.needsRefresh) {
      await saving.refreshCurrent(dialog.syncRefreshedRevision);
      return;
    }
    if (confirmation.action === "withdraw" && intake.decisions?.hasCommitment) {
      return;
    }
    const change = intakeConfirmationChange(confirmation.action, values);
    if (!change) {
      return;
    }

    if (
      !editing.ready &&
      (confirmation.action === "delete" || confirmation.action === "discard_revision")
    ) {
      return;
    }
    const failure = await save(change, confirmation.revision, () => {
      setConfirmation(null);
      setSection(null);
      if (confirmation.action === "withdraw" || confirmation.action === "reinstate") {
        // Unsaved edits stay available; they reconcile against the latest case after reinstatement.
        return;
      }
      drafts.clearRevisionDrafts();
    });
    if (failure?.status === "conflict") {
      dialog.requireRefresh();
    } else {
      setError(failure);
    }
  };

  return {
    saveDraft,
    rename: intakeRenameAction(application, data, editing, saving),
    act,
    confirm,
  };
};

const intakeRenameAction = (
  application: IntakeApplication,
  data: IntakeData,
  editing: ReturnType<typeof useIntakeEditing>,
  saving: ReturnType<typeof useIntakeSave>,
) => {
  const { updateDraft, latest, setSection } = editing;
  const intake = data.state;
  const { save } = saving;
  return async (title: string) => {
    if (!editing.ready || editing.unsavedContent) {
      return { status: "busy" } as const;
    }
    const change = intakeRenameCommand(application, intake.workingRevision, title);
    if (change?.action === "save_content") {
      return save(change);
    }

    const editTitle = (revision: number) => {
      updateDraft({ ...newIntakeDraft("title", latest, revision), value: { title } });
      setSection("title");
    };

    if (!change) {
      editTitle(intake.revision);
      return null;
    }

    // Starting a correction copies the current submission; keep the entered title even if refresh fails.
    return save(change, intake.revision, (revision) => {
      editing.recordTitleCorrection(revision);
      editTitle(revision);
    });
  };
};

export type ApplicationIntakeController = ReturnType<typeof useApplicationIntake>;
