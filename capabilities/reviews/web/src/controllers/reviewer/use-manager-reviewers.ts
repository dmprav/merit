import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

import { useWorkflowRefresh } from "@merit/query/refresh";
import type { ReviewerSummary, ReviewerEvent } from "@merit/reviews/api";

import type { ManagerReviewerData } from "../../contracts/reviewer";

type Assignments = (ReviewerSummary & { history?: ReviewerEvent[] })[];

type ManagerFailure = Exclude<Awaited<ReturnType<ManagerReviewerData["invite"]>>, { status: "ok" }>;

export const useManagerReviewers = (
  data: ManagerReviewerData | undefined,
  reviewRevision: number,
) => {
  const [failure, setFailure] = useState<ManagerFailure | null>(null);
  const [pending, setPending] = useState(false);
  const receipt = useRef<{ key: string; id: string } | null>(null);
  const records = useReviewerAssignments(data, reviewRevision);
  const [changedAssignmentId, setChangedAssignmentId] = useState<string | null>(null);

  const command = async (
    key: string,
    operation: (id: string) => ReturnType<ManagerReviewerData["invite"]>,
    assignmentId?: string,
  ) => {
    if (!data || pending || records.refreshing) {
      return false;
    }
    if (records.awaitingCurrent) {
      await records.retry();
      return false;
    }
    const id = receipt.current?.key === key ? receipt.current.id : crypto.randomUUID();
    receipt.current = { key, id };
    setPending(true);
    setFailure(null);
    let succeeded = false;
    try {
      const result = await operation(id);
      if (result.status !== "ok") {
        setFailure(result);
        if (result.status === "conflict") {
          setChangedAssignmentId(assignmentId ?? null);
          await records.readCurrent();
        }
        if (result.status !== "unavailable") {
          receipt.current = null;
        }
      } else {
        receipt.current = null;
        succeeded = true;
        await records.acceptSaved(result.value);
      }
    } catch {
      setFailure({ status: "unavailable" });
    }
    setPending(false);
    return succeeded;
  };

  return data
    ? {
        historySource: data.historySource,
        assignments: records.assignments,
        failure,
        latestAfterConflict: (assignment: ReviewerSummary | null) =>
          assignment && changedAssignmentId === assignment.id
            ? (records.assignments.find((item) => item.id === assignment.id) ?? null)
            : assignment,
        refreshError: records.refreshError,
        pending: pending || records.refreshing,
        loaded: records.loaded,
        refresh: () => {
          setFailure(null);
          return records.retry();
        },
        invite: (requestId: string, due: string | null) =>
          command(`invite:${requestId}:${due}`, (id) => data.invite(requestId, due, id)),
        manage: (
          assignment: ReviewerSummary,
          action: Parameters<ManagerReviewerData["manage"]>[1],
          note = "",
        ) =>
          command(
            `${assignment.id}:${assignment.revision}:${action}:${note}`,
            (id) => data.manage(assignment, action, note, id),
            assignment.id,
          ),
      }
    : null;
};

/** Retains confirmed assignments and owns read recovery independently of command outcomes. */
const useReviewerAssignments = (data: ManagerReviewerData | undefined, reviewRevision: number) => {
  const [assignments, setAssignments] = useState<Assignments>([]);
  const [loaded, setLoaded] = useState(false);
  const [awaitingCurrent, setAwaitingCurrent] = useState(false);
  const savedRefreshPending = useRef(false);
  const readSequence = useRef(0);
  const readAssignments = useCallback(async () => {
    const sequence = ++readSequence.current;
    if (!data) {
      return;
    }
    const result = await data.read();
    if (sequence !== readSequence.current) {
      return;
    }
    if (result.status !== "ok") {
      throw new Error("Reviewer assignments could not be loaded");
    }
    setAssignments(result.value);
    setAwaitingCurrent(false);
    setLoaded(true);
  }, [data]);
  const { refresh, refreshError, refreshing } = useWorkflowRefresh(async (context) => {
    await readAssignments();
    if (context === "saved") {
      await data?.refresh();
    }
  });

  const refreshSaved = async () => {
    savedRefreshPending.current = true;
    await refresh("saved");
    savedRefreshPending.current = false;
  };

  const retry = () => (refreshError === "saved" ? refreshSaved() : refresh("read"));

  const refreshAssignments = useEffectEvent(() => {
    // A saved refresh already reloads assignments; a partial read must not clear its outcome.
    if (!savedRefreshPending.current) {
      void retry();
    }
  });
  useEffect(() => {
    refreshAssignments();
  }, [readAssignments, reviewRevision]);

  return {
    assignments,
    loaded,
    refreshError,
    refreshing,
    retry,
    awaitingCurrent,
    readCurrent: () => {
      setAwaitingCurrent(true);
      return refresh("read");
    },
    acceptSaved: async (assignment: ReviewerSummary) => {
      setAssignments((current) =>
        current.some((item) => item.id === assignment.id)
          ? current.map((item) => (item.id === assignment.id ? { ...item, ...assignment } : item))
          : [...current, assignment],
      );
      await refreshSaved();
    },
  };
};
