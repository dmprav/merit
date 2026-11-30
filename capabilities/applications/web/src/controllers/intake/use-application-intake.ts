import { useMutation } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";

import {
  canEditIntakeContent,
  isWithdrawn,
  canStartIntakeRevision,
  missingIntakeFields,
  intakeContent,
  type IntakeApplication,
  type IntakeChange,
} from "@merit/applications/domain";
import { useWorkflowRefresh } from "@merit/query/refresh";

import type {
  CurrentIntake,
  IntakeActivity,
  IntakeData,
  IntakeFailure,
} from "../../contracts/intake";
import { useIntakeDrafts } from "./drafts";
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
  reconcileIntake,
  type IntakeConfirmation,
  type IntakeConfirmationValues,
  type IntakeDraft,
  type IntakeSection,
} from "./intake-state";

type UseApplicationIntakeOptions = {
  activity: IntakeActivity;
  application: IntakeApplication;
  data: IntakeData;
  onDeleted: () => Promise<void>;
};

type PendingConfirmation = { action: IntakeConfirmation; revision: number };

/** The open confirmation, and a count of openings that keys dialogs so each starts with fresh input. */
const useConfirmationState = () => {
  const [confirmation, setConfirmation] = useState<PendingConfirmation | null>(null);
  const [openings, setOpenings] = useState(0);

  const countOpening = (action: IntakeConfirmation | null) =>
    action && setOpenings((count) => count + 1);

  return [confirmation, setConfirmation, openings, countOpening] as const;
};

export const useApplicationIntake = ({
  application,
  activity,
  data,
  onDeleted,
}: UseApplicationIntakeOptions) => {
  const [confirmation, setConfirmation, openings, countOpening] = useConfirmationState();
  const saving = useIntakeSave(data, onDeleted, () => setConfirmation(null));
  const editing = useIntakeEditing(application, data, saving.busy);
  const actions = intakeActions(application, data, editing, saving, confirmation, setConfirmation);
  const intake = data.state;
  const decisions = intake.decisions ?? { hasDecision: false, hasCommitment: false };
  return {
    editor: {
      ready: editing.ready,
      pdfUpload: data.pdfUpload,
      application,
      workspaceSlug: data.workspaceSlug,
      section: editing.section,
      draft: editing.draft,
      latest: editing.latest,
      workingRevision: intake.workingRevision,
      pending: saving.pending,
      reason: editing.reason,
      conflict: intakeDraftConflict(editing, intake),
      discard: editing.discard,
      updateDraft: editing.updateDraft,
      changeReason: editing.changeReason,
      keepMyChanges: () => editing.reconcile("mine"),
      useLatestSavedValues: () => editing.reconcile("saved"),
      saveDraft: actions.saveDraft,
    },
    ready: editing.ready,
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
    canOpen: (target: IntakeSection) =>
      !isWithdrawn(application) &&
      editing.section !== target &&
      (target === "details" ||
        editing.changed(target) ||
        canEditIntakeContent(application, intake.workingRevision)),
    section: editing.section,
    preparing: editing.preparing,
    pending: saving.pending,
    unsavedContent: editing.unsavedContent,
    confirmation: confirmation?.action ?? null,
    confirmationKey: openings,
    setConfirmation: (action: IntakeConfirmation | null) => {
      if (!saving.busy.current) {
        saving.setError(null);
        countOpening(action);
        setConfirmation(action ? { action, revision: intake.revision } : null);
      }
    },
    error: saving.error,
    refreshError: saving.refreshError !== null,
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
    refresh: () => saving.refreshAfterSave("saved"),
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
  const { drafts: applicationEdits, setDraft: setApplicationEdit, ready } = useIntakeDrafts();
  const [section, setSection] = useState<IntakeSection | null>(null);
  const latest = intakeSnapshot(application, intake.workingRevision);

  const key = (target: IntakeDraft["section"]) => `${data.draftKey}:${target}`;

  const draftFor = (target: IntakeDraft["section"]) => applicationEdits[key(target)];

  const changed = (target: IntakeDraft["section"]) => intakeDraftChanged(draftFor(target));

  const draft = section ? draftFor(section) : undefined;
  useLayoutEffect(() => {
    if (ready && section && !draft) {
      setApplicationEdit(
        `${data.draftKey}:${section}`,
        buildIntakeDraft(section, latest, intake.revision),
      );
    }
  }, [ready, section, draft, setApplicationEdit, data.draftKey, latest, intake.revision]);
  const reasonDraft = draftFor("reason");

  const updateDraft = (next: IntakeDraft) => setApplicationEdit(key(next.section), next);

  const close = () => {
    if (draft && !intakeDraftChanged(draft)) {
      setApplicationEdit(key(draft.section), undefined);
    }
    setSection(null);
  };

  const changeReason = (value: string) =>
    updateDraft({
      ...(reasonDraft?.section === "reason"
        ? reasonDraft
        : newIntakeDraft("reason", latest, intake.revision)),
      value: { reason: value },
    });

  const reconcile = (source: "mine" | "saved") => {
    if (draft) {
      const parts = draft.section === "details" || !reasonDraft ? [draft] : [draft, reasonDraft];
      for (const part of parts) {
        updateDraft(reconcileIntake(part, latest, intake.revision, source));
      }
    }
  };

  const discard = () => {
    if (!section) {
      return;
    }

    setApplicationEdit(key(section), undefined);
    if (section !== "details") {
      setApplicationEdit(key("reason"), undefined);
    }
    setSection(null);
  };

  return {
    ready,
    // A withdrawal saved elsewhere hides an open editor; its stored draft returns on reinstatement.
    section: isWithdrawn(application) ? null : section,
    setSection,
    draft,
    latest,
    reasonDraft,
    reason: reasonDraft?.section === "reason" ? reasonDraft.value.reason : latest.reason,
    discard,
    updateDraft,
    changeReason,
    reconcile,
    preparing: application.intakeStatus === "in_preparation",
    unsavedContent: (["title", "metadata", "content", "reason"] as const).some(changed),
    changed,
    open: (next: IntakeSection) => {
      if (!busy.current) {
        setSection(next);
      }
    },
    close,
    key,
    setApplicationEdit,
  };
};

type DraftCommand = ReturnType<typeof intakeDraftCommand>;

type IntakeWrite = {
  change: IntakeChange;
  revision: number;
  reconcile?: (current: CurrentIntake) => DraftCommand;
};

const persistIntake = async (data: IntakeData, { change, revision, reconcile }: IntakeWrite) => {
  const first = await data.save(change, revision);
  if (first.status !== "conflict") {
    return first;
  }
  // A refresh failure cannot replace the known write outcome or authorize a retry.
  const latest = await data.refreshCurrent().catch(() => undefined);
  if (!latest || !reconcile || latest.state.revision <= revision) {
    return first;
  }
  const next = reconcile(latest);
  if (next.status !== "ok") {
    return next;
  }
  const retried = await data.save(next.change, next.revision);
  if (retried.status === "conflict") {
    await data.refreshCurrent().catch(() => undefined);
  }
  return retried;
};

const useIntakeSave = (
  data: IntakeData,
  onDeleted: () => Promise<void>,
  onDeleteCommitted: () => void,
) => {
  const intake = data.state;
  const [error, setError] = useState<IntakeFailure | null>(null);
  const {
    refresh: refreshAfterSave,
    refreshError,
    refreshing,
  } = useWorkflowRefresh(() => data.refresh());
  const [saved, setSaved] = useState(0);
  const mutation = useMutation({
    mutationFn: (write: IntakeWrite) => persistIntake(data, write),
  });
  const busy = useRef(false);

  const save = async (
    change: IntakeChange,
    expectedRevision?: number,
    onCommitted?: (revision: number) => void,
    reconcile?: IntakeWrite["reconcile"],
  ): Promise<IntakeFailure | null> => {
    if (busy.current) {
      return { status: "busy" };
    }

    busy.current = true;
    setError(null);

    let failure: IntakeFailure | null = null;
    try {
      const response = await mutation.mutateAsync({
        change,
        revision: expectedRevision ?? intake.revision,
        reconcile,
      });
      if (response.status !== "ok") {
        failure = response;
      } else {
        setSaved((value) => value + 1);
        if (change.action === "delete") {
          onDeleteCommitted();
          void onDeleted();
        }
        onCommitted?.(response.revision);

        // Refresh failures must not turn a committed save into a reported failure.
        await refreshAfterSave("saved");
      }
    } catch {
      failure = { status: "unavailable" };
    }

    busy.current = false;
    return failure;
  };

  return {
    save,
    busy,
    setError,
    error,
    refreshError,
    refreshing,
    saved,
    refreshAfterSave,
    pending: mutation.isPending || refreshing,
  };
};

const intakeActions = (
  application: IntakeApplication,
  data: IntakeData,
  editing: ReturnType<typeof useIntakeEditing>,
  saving: ReturnType<typeof useIntakeSave>,
  confirmation: PendingConfirmation | null,
  setConfirmation: (confirmation: null) => void,
) => {
  const intake = data.state;
  const { reasonDraft, setApplicationEdit, key, setSection } = editing;
  const { save, setError } = saving;

  const saveDraft = async (next: IntakeDraft) => {
    const prepare = (current: CurrentIntake) => intakeDraftCommand(next, current, reasonDraft);

    const command = prepare({ application, state: intake });
    if (command.status !== "ok") {
      return command;
    }

    return save(
      command.change,
      command.revision,
      () => {
        setApplicationEdit(key(next.section), undefined);
        if (next.section !== "details") {
          setApplicationEdit(key("reason"), undefined);
        }
        setSection(null);
      },
      prepare,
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
    const change = confirmation && intakeConfirmationChange(confirmation.action, values);
    if (!confirmation || !change) {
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
      for (const target of ["title", "metadata", "content", "reason"] as const) {
        setApplicationEdit(key(target), undefined);
      }
    });
    setError(failure);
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
    return save(change, intake.revision, editTitle);
  };
};

export type ApplicationIntakeController = ReturnType<typeof useApplicationIntake>;
