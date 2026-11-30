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
  type IntakeConfirmation,
  type IntakeConfirmationValues,
  type IntakeDraft,
  type IntakeSection,
} from "./intake-state";
import { useIntakeConfirmation, type PendingConfirmation } from "./use-intake-confirmation";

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
  const actions = intakeActions(application, data, editing, saving, confirmation, setConfirmation);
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
      pending: saving.pending,
      reason: editing.reason,
      conflictRevision: intakeDraftConflict(editing, intake) ? intake.revision : undefined,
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
    error: saving.error ?? (changed ? { status: "conflict" as const } : null),
    refreshError: saving.refreshError,
    needsRefresh: saving.needsRefresh,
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
        true,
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
    // A withdrawn case exposes changed writing for copy or discard.
    section:
      isWithdrawn(application) && !intakeDraftChanged(draft) && !intakeDraftChanged(reasonDraft)
        ? null
        : section,
    setSection,
    draft,
    latest,
    reasonDraft,
    reason: reasonDraft?.section === "reason" ? reasonDraft.value.reason : latest.reason,
    discard,
    updateDraft,
    changeReason,
    canOpen: (target: IntakeSection) =>
      !isWithdrawn(application) &&
      section !== target &&
      (target === "details" ||
        changed(target) ||
        canEditIntakeContent(application, intake.workingRevision)),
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

const persistIntake = async (
  data: IntakeData,
  { change, revision, reconcile }: IntakeWrite,
  rejected: (revision: number) => void,
) => {
  const first = await data.save(change, revision);
  if (first.status !== "conflict") {
    return first;
  }
  // A refresh failure cannot replace the known write outcome or authorize a retry.
  rejected(revision);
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
    rejected(next.revision);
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
  } = useWorkflowRefresh((context) =>
    context === "saved" ? data.refresh() : data.refreshCurrent(),
  );
  const [saved, setSaved] = useState(0);
  const [rejectedRevision, setRejectedRevision] = useState<number>();
  const needsRefresh = rejectedRevision !== undefined && intake.revision <= rejectedRevision;
  const mutation = useMutation({
    mutationFn: (write: IntakeWrite) => persistIntake(data, write, setRejectedRevision),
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

    if (needsRefresh) {
      await refreshAfterSave("read");
      return { status: "conflict" };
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
        if (response.status === "invalid" && response.error === "round_ended") {
          await refreshAfterSave("read");
        }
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
    needsRefresh,
    refreshCurrent: () => refreshAfterSave("read"),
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
        setApplicationEdit(key(next.section), undefined);
        if (next.section !== "details") {
          setApplicationEdit(key("reason"), undefined);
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
    if (saving.needsRefresh) {
      await saving.refreshCurrent();
      return;
    }
    if (confirmation?.action === "withdraw" && intake.decisions?.hasCommitment) {
      return;
    }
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
    const failure = await save(change, intake.revision, () => {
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
