import { useMutation } from "@tanstack/react-query";
import { useEffect, useState, type RefObject } from "react";

import type { PreparationData, PreparationFailure } from "../../contracts/preparation";
import { type PreparationSection } from "./preparation-state";

export type PreparationProblem = PreparationFailure | { status: "busy" };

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

export const useRoundDeletion = ({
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
