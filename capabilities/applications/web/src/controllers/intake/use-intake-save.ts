import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { type IntakeChange } from "@merit/applications/domain";
import { useWorkflowRefresh } from "@merit/query/refresh";

import type { CurrentIntake, IntakeData, IntakeFailure } from "../../contracts/intake";
import type { intakeDraftCommand } from "./intake-state";

type DraftCommand = ReturnType<typeof intakeDraftCommand>;

type IntakeWrite = {
  change: IntakeChange;
  revision: number;
  reconcile?: (current: CurrentIntake) => DraftCommand;
};

const persistIntake = async (
  data: IntakeData,
  { change, revision, reconcile }: IntakeWrite,
  refreshConflict: (revision: number) => Promise<CurrentIntake | void>,
) => {
  const first = await data.save(change, revision);
  if (first.status !== "conflict") {
    return first;
  }
  // A refresh failure cannot replace the known write outcome or authorize a retry.
  const latest = await refreshConflict(revision);
  if (!latest || !reconcile || latest.state.revision <= revision) {
    return first;
  }
  const next = reconcile(latest);
  if (next.status !== "ok") {
    return next;
  }
  const retried = await data.save(next.change, next.revision);
  if (retried.status === "conflict") {
    await refreshConflict(next.revision);
  }
  return retried;
};

type OnRead = (current: CurrentIntake | void) => void;

const useIntakeRefresh = (data: Pick<IntakeData, "refresh" | "refreshCurrent">) => {
  const readRequest = useRef<{ onSuccess: OnRead } | undefined>(undefined);
  const { refresh, refreshError, refreshing } = useWorkflowRefresh(async (context) => {
    if (context === "saved") {
      await data.refresh();
    } else {
      const request = readRequest.current;
      const current = await data.refreshCurrent();
      if (request && readRequest.current === request) {
        readRequest.current = undefined;
        request.onSuccess(current);
      }
    }
  });

  const refreshAfterSave = (context: Parameters<typeof refresh>[0], onSuccess?: OnRead) => {
    readRequest.current = onSuccess && { onSuccess };
    return refresh(context);
  };

  return {
    refreshAfterSave,
    refreshCurrent: (onSuccess?: OnRead) => refreshAfterSave("read", onSuccess),
    refreshError,
    refreshing,
  };
};

export const useIntakeSave = (
  data: IntakeData,
  onDeleted: () => Promise<void>,
  onDeleteCommitted: () => void,
) => {
  const intake = data.state;
  const [error, setError] = useState<IntakeFailure | null>(null);
  const { refreshAfterSave, refreshCurrent, refreshError, refreshing } = useIntakeRefresh(data);
  const [saved, setSaved] = useState(0);
  const [rejectedRevision, setRejectedRevision] = useState<number>();
  const needsRefresh = rejectedRevision !== undefined && intake.revision <= rejectedRevision;

  const refreshConflict = async (revision: number): Promise<CurrentIntake | void> => {
    setRejectedRevision(revision);
    let latest: CurrentIntake | void = undefined;
    await refreshCurrent((current) => {
      latest = current;
    });
    return latest;
  };

  const mutation = useMutation({
    mutationFn: (write: IntakeWrite) => persistIntake(data, write, refreshConflict),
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
    refreshCurrent,
    pending: mutation.isPending || refreshing,
  };
};
