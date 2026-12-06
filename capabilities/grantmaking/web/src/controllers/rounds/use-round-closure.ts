import { useEffect, useRef, useState } from "react";

import type { RoundClosureSummary } from "@merit/grantmaking/api";
import { useWorkflowRefresh } from "@merit/query/refresh";

import type { RoundClosureData } from "../../contracts/pages";

type Unresolved = RoundClosureSummary["unresolved"][number];

/** Always confirm against the preview the manager saw. A stale read cannot replace a reopened dialog. */
export const useRoundClosure = (data: RoundClosureData) => {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<RoundClosureSummary>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = loading || saving;
  const [error, setError] = useState<"loadFailed" | "saveFailed" | "changed">();
  const [endedCount, setEndedCount] = useState(0);
  const request = useRef(0);

  const { refresh, refreshError } = useWorkflowRefresh(() => data.refresh());

  const load = async (message?: "saveFailed" | "changed") => {
    const id = ++request.current;
    setLoading(true);
    setSummary(undefined);
    setError(message);
    const result = await data.read().catch(() => ({ status: "unavailable" }) as const);
    if (id !== request.current) {
      return;
    }
    if (result.status === "ok") {
      setSummary(result.summary);
      if (result.summary.endedAt) {
        await refresh("saved");
      }
    } else {
      setError("loadFailed");
    }
    if (id === request.current) {
      setLoading(false);
    }
  };

  const save = async (application?: Unresolved) => {
    if (pending || !summary) {
      return;
    }
    setSaving(true);
    setError(undefined);
    const operation = application
      ? data.confirmConditions(application.publicId, application.decisionRevision)
      : data.end(summary.token);
    const result = await operation.catch(() => ({ status: "unavailable" }) as const);
    if (result.status !== "ok" && result.status !== "ended") {
      await load(
        ["unresolved", "conflict", "invalid"].includes(result.status) ? "changed" : "saveFailed",
      );
      setSaving(false);
      return;
    }
    if (application) {
      await load();
    } else {
      setSummary(undefined);
      setOpen(false);
      setEndedCount((count) => count + 1);
    }
    await refresh("saved");
    setSaving(false);
  };

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (next) {
      void load();
    } else {
      request.current++;
    }
  };

  return {
    open,
    changeOpen,
    summary,
    pending,
    saving,
    error,
    refreshError,
    endedCount,
    load,
    save,
    retryRefresh: () => refresh(refreshError ?? "saved"),
  };
};

/** An ended round's closing summary, read once the section shows; `retry` reads it again. */
export const useEndedRoundClosure = (data: RoundClosureData) => {
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{ summary?: RoundClosureSummary; failed: boolean }>({
    failed: false,
  });

  useEffect(() => {
    let current = true;
    setRead({ failed: false });
    void data
      .read()
      .catch(() => ({ status: "unavailable" }) as const)
      .then((result) => {
        if (current) {
          setRead(
            result.status === "ok" ? { summary: result.summary, failed: false } : { failed: true },
          );
        }
      });
    return () => {
      current = false;
    };
  }, [data, attempt]);

  return { ...read, retry: () => setAttempt((count) => count + 1) };
};
