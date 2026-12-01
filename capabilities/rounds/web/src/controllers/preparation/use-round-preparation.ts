import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState, type RefObject } from "react";

import { sameDraftValue } from "@merit/drafts";
import { useWorkflowRefresh } from "@merit/query/refresh";

import type {
  PreparationData,
  PreparationFailure,
  PreparationRound,
} from "../../contracts/preparation";
import { usePreparationDrafts } from "./drafts";
import {
  buildPreparationDraft,
  draftChange,
  preparationDraft,
  hasPreparationDraft,
  hasPreparationChanges,
  hasPreparationSectionConflict,
  rebasePreparationDraft,
  type PreparationDraft,
  type PreparationSection,
} from "./preparation-state";

export type PreparationProblem = PreparationFailure | { status: "busy" };

type UseRoundPreparationOptions = {
  round: PreparationRound;
  data: PreparationData;
  onDeleted: () => Promise<void>;
  onRestoreFocus: (section: PreparationSection | null) => void;
};

const preparePreparationFormDraft = ({
  draft,
  round,
  revision,
  updateDraft,
  onAlreadyApplied,
}: {
  draft: PreparationDraft;
  round: PreparationRound;
  revision: number;
  updateDraft: (draft: PreparationDraft) => void;
  onAlreadyApplied: (draft: PreparationDraft) => void;
}) => {
  if (draft.mixedBasis) {
    return { current: draft, problem: { status: "conflict" as const } };
  }
  if (!hasPreparationChanges(draft)) {
    return null;
  }
  if (draft.revision === revision) {
    return { current: draft, problem: null };
  }
  if (hasPreparationSectionConflict(draft, round)) {
    return { current: draft, problem: { status: "conflict" as const } };
  }
  const rebased = rebasePreparationDraft(draft, round, revision);
  updateDraft(rebased);
  if (!hasPreparationChanges(rebased)) {
    onAlreadyApplied(rebased);
    return null;
  }
  return { current: rebased, problem: null };
};

type RoundDeletionOptions = {
  empty: boolean;
  ready: boolean;
  revision: number;
  busyRef: RefObject<boolean>;
  setPending: (pending: boolean) => void;
  refresh: (context: "read" | "saved") => Promise<void>;
  onDelete: PreparationData["delete"];
  onDeleted: () => Promise<void>;
  onRestoreFocus: (section: PreparationSection | null) => void;
  onCommitted: () => void;
};

const useRoundDeletion = ({
  empty,
  ready,
  revision,
  busyRef,
  setPending,
  refresh,
  onDelete,
  onDeleted,
  onRestoreFocus,
  onCommitted,
}: RoundDeletionOptions) => {
  const deleteMutation = useMutation({ mutationFn: onDelete });
  const [deleteRevision, setDeleteRevision] = useState<number | null>(null);
  const [deleteError, setDeleteError] = useState<PreparationProblem | null>(null);
  const [leaveFailure, setLeaveFailure] = useState<{ error: unknown } | null>(null);
  if (leaveFailure) {
    // Leaving the deleted round failed: the route's error boundary handles it like any page error.
    throw leaveFailure.error;
  }

  useEffect(() => {
    setDeleteRevision((opened) => (empty ? opened : null));
  }, [empty]);

  const setDeleting = (open: boolean) => {
    if (busyRef.current) {
      return;
    }
    setDeleteRevision(open ? revision : null);
    setDeleteError(null);
    if (!open) {
      onRestoreFocus(null);
    }
  };

  const confirmDelete = async () => {
    if (busyRef.current || !ready || !empty || deleteRevision === null) {
      return;
    }
    if (deleteError?.status === "conflict" && revision === deleteRevision) {
      return refresh("read");
    }
    setDeleteRevision(revision);
    busyRef.current = true;
    setPending(true);
    setDeleteError(null);
    let deleted = false;
    try {
      const result = await deleteMutation.mutateAsync(revision);
      if (result.status !== "ok") {
        setDeleteError(result);
        await refresh("read");
      } else {
        deleted = true;
      }
    } catch {
      setDeleteError({ status: "unavailable" });
    }
    if (!deleted) {
      busyRef.current = false;
      setPending(false);
      return;
    }
    // The round is gone: stay busy so nothing edits it while the person leaves.
    setDeleteRevision(null);
    onCommitted();
    try {
      await onDeleted();
    } catch (error) {
      setLeaveFailure({ error });
    }
  };

  return {
    deleting: deleteRevision !== null,
    deleteError:
      deleteError ??
      (deleteRevision !== null && deleteRevision !== revision
        ? { status: "conflict" as const }
        : null),
    needsDeleteRefresh: deleteError?.status === "conflict" && deleteRevision === revision,
    setDeleting,
    confirmDelete,
  };
};

// oxlint-disable-next-line max-lines-per-function -- Editing, save, and undo coordinate the same busy guard and drafts.
export const useRoundPreparation = ({
  round,
  data,
  onDeleted,
  onRestoreFocus,
}: UseRoundPreparationOptions) => {
  const { drafts: edits, setDraft: setEdit, ready } = usePreparationDrafts();
  const [editing, setEditing] = useState<PreparationSection | null>(null);
  const [error, setError] = useState<PreparationProblem | null>(null);
  const [pending, setPending] = useState(false);
  const [rejectedRevision, setRejectedRevision] = useState<number>();
  const needsRefresh = rejectedRevision !== undefined && data.state.revision <= rejectedRevision;
  const [submitted, setSubmitted] = useState<PreparationDraft>();
  const busyRef = useRef(false);
  const [undo, setUndo] = useState<{ revision: number; draft: PreparationDraft } | null>(null);
  const [feedback, setFeedback] = useState<{
    event: number;
    outcome: "saved" | "undoable" | "undone" | null;
  }>({
    event: 0,
    outcome: null,
  });
  const { refresh, refreshError } = useWorkflowRefresh((context) =>
    context === "saved" ? data.refresh() : data.refreshCurrent(),
  );

  const key = (section: PreparationSection) => `${data.draftKey}/${section}`;

  const draftFor = (section: PreparationSection) => {
    const entry = edits[key(section)];
    return entry?.section === section
      ? entry
      : submitted?.section === section
        ? submitted
        : undefined;
  };

  const waitingForRecovery = useRef(false);
  useEffect(() => {
    if (
      ready &&
      editing &&
      submitted?.section !== editing &&
      !edits[`${data.draftKey}/${editing}`]
    ) {
      if (!waitingForRecovery.current) {
        setEditing(null);
        onRestoreFocus(editing);
        return;
      }
      setEdit(
        `${data.draftKey}/${editing}`,
        buildPreparationDraft(editing, round, data.state.revision),
        true,
      );
    }
    if (ready) {
      waitingForRecovery.current = false;
    }
  }, [
    ready,
    editing,
    submitted,
    edits,
    setEdit,
    data.draftKey,
    round,
    data.state.revision,
    onRestoreFocus,
  ]);

  const updateDraft = (draft: PreparationDraft) => setEdit(key(draft.section), draft);

  const clearDraft = (
    section: PreparationSection,
    submitted: PreparationDraft | undefined,
    pristine?: boolean,
  ) =>
    setEdit(
      key(section),
      (latest) => (sameDraftValue(latest, submitted) ? undefined : latest),
      pristine,
    );

  const close = ({ restoreFocus = true }: { restoreFocus?: boolean } = {}) => {
    if (busyRef.current) {
      return;
    }

    const section = editing;
    const draft = section ? draftFor(section) : undefined;
    if (section && draft && !hasPreparationDraft(draft)) {
      clearDraft(section, draft, true);
    }
    setEditing(null);
    if (section && restoreFocus) {
      onRestoreFocus(section);
    }
  };

  const open = (section: PreparationSection) => {
    if (busyRef.current) {
      return;
    }

    const draft = draftFor(section);
    if (ready && (!draft || !hasPreparationDraft(draft))) {
      setEdit(key(section), buildPreparationDraft(section, round, data.state.revision), true);
    }
    waitingForRecovery.current = !ready;
    setError(null);
    setEditing(section);
  };

  const discard = (section: PreparationSection) => {
    if (busyRef.current) {
      return;
    }

    clearDraft(section, draftFor(section));
    close();
  };

  const editMutation = useMutation({
    mutationFn: ({
      draft,
      requireCurrentRevision,
      revision,
    }: {
      draft: PreparationDraft;
      revision: number;
      requireCurrentRevision?: boolean;
    }) =>
      data.save(
        draftChange(draft),
        revision,
        requireCurrentRevision ? { requireCurrentRevision: true } : undefined,
      ),
  });

  const recordSaved = (
    draft: PreparationDraft,
    mode: "form" | "quick" | "undo",
    revision: number,
  ) => {
    const undoable = mode === "quick" && revision !== draft.revision;
    setUndo(
      undoable
        ? {
            revision,
            draft: buildPreparationDraft(draft.section, round, data.state.revision),
          }
        : null,
    );
    clearDraft(draft.section, mode === "form" ? draft : draftFor(draft.section));
    setEditing(null);
    setFeedback((previous) => ({
      event: previous.event + 1,
      outcome: undoable ? "undoable" : mode === "undo" ? "undone" : "saved",
    }));
  };

  const prepareFormDraft = (draft: PreparationDraft) =>
    preparePreparationFormDraft({
      draft,
      round,
      revision: data.state.revision,
      updateDraft,
      onAlreadyApplied: (rebased) => {
        recordSaved(rebased, "form", data.state.revision);
        onRestoreFocus(rebased.section);
      },
    });

  const commitPreparationDraft = async (
    current: PreparationDraft,
    mode: "form" | "quick" | "undo",
    replaceRevision: number | undefined,
  ): Promise<PreparationProblem | null> => {
    const revision = replaceRevision ?? current.revision;
    try {
      const result = await editMutation.mutateAsync({
        revision,
        draft: current,
        requireCurrentRevision: mode === "undo" || replaceRevision !== undefined,
      });
      if (result.status !== "ok") {
        setError(result);
        if (result.status === "conflict") {
          setRejectedRevision(revision);
          setUndo(null);
        }
        if (result.status === "conflict" || result.status === "invalid") {
          await refresh("read");
        }
        return result;
      }
      recordSaved(current, mode, result.revision);
      // A committed save stays successful even when the subsequent read fails.
      await refresh("saved");
      return null;
    } catch {
      const unavailable: PreparationProblem = { status: "unavailable" };
      setError(unavailable);
      return unavailable;
    }
  };

  const save = async (
    draft: PreparationDraft,
    mode: "form" | "quick" | "undo" = "form",
    replaceRevision?: number,
  ): Promise<PreparationProblem | null> => {
    if (busyRef.current || !ready) {
      return { status: "busy" };
    }
    if (needsRefresh) {
      await refresh("read");
      return { status: "conflict" };
    }
    let current = draft;
    if (replaceRevision !== undefined) {
      if (replaceRevision !== data.state.revision) {
        return { status: "conflict" };
      }
      setSubmitted(draft);
    } else if (mode === "form") {
      const prepared = prepareFormDraft(draft);
      if (!prepared) {
        return null;
      }
      if (prepared.problem) {
        return prepared.problem;
      }
      current = prepared.current;
      setSubmitted(current);
    }

    busyRef.current = true;
    setPending(true);
    setError(null);
    const saveError = await commitPreparationDraft(current, mode, replaceRevision);
    if (saveError && mode === "form") {
      setEdit(key(current.section), (latest) => latest ?? current);
    }
    setSubmitted(undefined);
    busyRef.current = false;
    setPending(false);
    if (!saveError) {
      onRestoreFocus(current.section);
    }
    return saveError;
  };

  const deletion = useRoundDeletion({
    empty: round.applicationCount === 0,
    ready,
    revision: data.state.revision,
    busyRef,
    setPending,
    refresh,
    onDelete: data.delete,
    onDeleted,
    onRestoreFocus,
    onCommitted: () => {
      setEditing(null);
      setUndo(null);
      clearPreparationDrafts(setEdit, key);
    },
  });

  return {
    ready,
    round,
    revision: data.state.revision,
    budgetHistory: data.state.budgetHistory,
    historySource: data.historySource,
    managers: data.state.managers,
    editing,
    pending,
    error,
    undo,
    feedback,
    refreshError,
    ...deletion,
    draftFor,
    updateDraft,
    open,
    close,
    discard,
    needsRefresh,
    saveDraft: (draft: PreparationDraft, replaceRevision?: number) =>
      save(draft, "form", replaceRevision),
    renameRound: (title: string) =>
      save({ ...preparationDraft("title", round, data.state.revision), value: { title } }, "quick"),
    changeMeetingDate: (meetingDate: string | null) => {
      const existing = draftFor("meetingDate");
      const base =
        existing?.section === "meetingDate"
          ? existing
          : preparationDraft("meetingDate", round, data.state.revision);
      return save({ ...base, value: { meetingDate: meetingDate ?? "" } }, "quick");
    },
    assignManager: (userId: string) => {
      const existing = draftFor("manager");
      const base =
        existing?.section === "manager"
          ? existing
          : preparationDraft("manager", round, data.state.revision);
      return save({ ...base, value: { userId } }, "quick");
    },

    refresh,
    undoSave: () =>
      undo && data.state.revision <= undo.revision
        ? save({ ...undo.draft, revision: undo.revision }, "undo")
        : Promise.resolve(null),
  };
};

const clearPreparationDrafts = (
  setEdit: ReturnType<typeof usePreparationDrafts>["setDraft"],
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
    setEdit(key(section), undefined);
  }
};
