import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useWorkflowRefresh } from "@merit/query/refresh";

import type { ApplicationContactData, IntakeSaveResult } from "../../contracts/intake";

const useContactRefresh = (data: ApplicationContactData, revision: number) => {
  const busy = useRef(false);

  const run = async (operation: () => Promise<void>) => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    await operation().finally(() => {
      busy.current = false;
    });
  };

  const [rejectedRevision, setRejectedRevision] = useState<number>();
  const [awaitingRead, setAwaitingRead] = useState(false);
  const needsRead =
    awaitingRead || (rejectedRevision !== undefined && revision <= rejectedRevision);
  const { refresh, refreshError, refreshing } = useWorkflowRefresh(async (context) => {
    if (context === "saved") {
      await data.refresh();
    } else {
      await data.refreshCurrent();
      setAwaitingRead(false);
    }
  });
  return {
    busy,
    run,
    refresh,
    refreshing,
    refreshError,
    needsRead,
    rejectedRevision,
    reject: (expectedRevision: number) => {
      setRejectedRevision(expectedRevision);
      setAwaitingRead(true);
    },
    clearRejection: () => setRejectedRevision(undefined),
    retryRefresh: () =>
      run(async () => {
        if (needsRead || refreshError) {
          await refresh(refreshError ?? "read");
        }
      }),
  };
};

const useContactSelection = (
  data: ApplicationContactData,
  contactId: string | null,
  revision: number,
  onSelected: () => void,
) => {
  const [saved, setSaved] = useState(0);
  const [undo, setUndo] = useState<{ contactId: string | null; revision: number } | null>(null);
  const [failure, setFailure] = useState<Exclude<IntakeSaveResult, { status: "ok" }> | null>(null);
  const read = useContactRefresh(data, revision);
  const { needsRead, refresh } = read;
  const mutation = useMutation({
    mutationFn: (input: { contactId: string | null; revision: number; undo: boolean }) =>
      input.undo
        ? data.selectContact(input.contactId, input.revision, { requireCurrentRevision: true })
        : data.selectContact(input.contactId, input.revision),
  });

  const save = (selected: string | null, expectedRevision: number, action: "select" | "undo") =>
    read.run(async () => {
      if (needsRead) {
        await refresh("read");
        return;
      }
      const isUndo = action === "undo";
      if (!isUndo && selected === contactId) {
        onSelected();
        return;
      }

      setFailure(null);

      try {
        const result = await mutation.mutateAsync({
          contactId: selected,
          revision: expectedRevision,
          undo: isUndo,
        });
        if (result.status !== "ok") {
          setFailure(result);
          if (
            result.status === "conflict" ||
            (result.status === "invalid" && result.error === "round_ended")
          ) {
            read.reject(expectedRevision);
            if (isUndo) {
              setUndo(null);
            }
            await refresh("read");
          }
        } else {
          read.clearRejection();
          setUndo(isUndo ? null : { contactId, revision: result.revision });
          setSaved((value) => value + 1);
          onSelected();

          await refresh("saved");
        }
      } catch {
        setFailure({ status: "unavailable" });
      }
    });

  return {
    busy: read.busy,
    rejectedRevision: read.rejectedRevision,
    needsRead,
    save,
    saved,
    canUndo: undo !== null && revision <= undo.revision,
    failure,
    clearFailure: () => setFailure(null),
    clearRejection: read.clearRejection,
    refreshError: read.refreshError,
    pending: mutation.isPending || read.refreshing,
    retryRefresh: read.retryRefresh,
    undoSelection: async () => {
      if (undo && revision <= undo.revision) {
        await save(undo.contactId, undo.revision, "undo");
      }
    },
  };
};

export const useApplicationContact = (
  data: ApplicationContactData,
  contactId: string | null,
  revision: number,
) => {
  const [open, setOpen] = useState(false);
  const [baseline, setBaseline] = useState(revision);
  const { busy, save, clearFailure, clearRejection, rejectedRevision, ...selection } =
    useContactSelection(data, contactId, revision, () => setOpen(false));

  return {
    ...selection,
    open,
    changeOpen: (next: boolean) => {
      if (busy.current) {
        return;
      }
      setOpen(next);
      if (next) {
        setBaseline(revision);
        clearFailure();
        if (!selection.needsRead) {
          clearRejection();
        }
      }
    },
    selectContact: (selected: string | null) =>
      save(selected, rejectedRevision !== undefined ? revision : baseline, "select"),
  };
};
