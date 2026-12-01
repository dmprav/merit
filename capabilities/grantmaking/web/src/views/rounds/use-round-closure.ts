import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { RoundClosureSummary } from "@merit/grantmaking/api";
import { showToast } from "@merit/ui/toast";

import type { RoundClosureData } from "../../contracts/pages";

type Unresolved = RoundClosureSummary["unresolved"][number];

/** Always confirm against the preview the manager saw. A stale read cannot replace a reopened dialog. */
export const useRoundClosure = (data: RoundClosureData) => {
  const { t } = useTranslation("fundingRounds");
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<RoundClosureSummary>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = loading || saving;
  const [error, setError] = useState<"loadFailed" | "saveFailed" | "changed">();
  const request = useRef(0);

  const refresh = async () => {
    try {
      await data.refresh();
    } catch {
      showToast({ tone: "warning", message: t("closure.refreshFailed") });
    }
  };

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
        await refresh();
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
      showToast({ tone: "success", message: t("closure.ended") });
    }
    await refresh();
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

  return { open, changeOpen, summary, pending, saving, error, load, save };
};
