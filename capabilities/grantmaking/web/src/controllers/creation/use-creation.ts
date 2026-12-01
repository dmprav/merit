import { useMutation } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { useWorkflowRefresh } from "@merit/query/refresh";

import type { CreationData, CreationDraft } from "../../contracts/creation";
import { useCreationDrafts } from "./drafts";

const emptyDraft = (): CreationDraft => ({
  requestId: crypto.randomUUID(),
  title: "",
  body: "",
  amount: "",
  meetingDate: "",
  applicant: "",
});

const hasInput = (draft: CreationDraft) =>
  Boolean(draft.pdfs?.length) ||
  [draft.title, draft.body, draft.amount, draft.meetingDate, draft.applicant].some((value) =>
    value.trim(),
  );

export const useCreation = (data: CreationData, locationKey?: string) => {
  const { t } = useTranslation("fundingRounds");
  const { drafts: creations, setDraft: setCreation, ready } = useCreationDrafts();
  const { target, draftKey: key } = data;
  const draft = creations[key];
  const [open, setOpen] = useState(false);
  // A shell-mounted composer closes on navigation without losing its draft or saved outcome.
  useEffect(() => setOpen(false), [locationKey]);
  useLayoutEffect(() => {
    if (open && ready && !draft) {
      setCreation(key, emptyDraft());
    }
  }, [open, ready, draft, setCreation, key]);
  const [created, setCreated] = useState<{ title: string; publicId: string } | null>(null);
  const { refresh, refreshError } = useWorkflowRefresh(() => data.refresh());
  const [openFailed, setOpenFailed] = useState(false);
  const mutation = useMutation({
    mutationFn: (value: CreationDraft) => data.create(value, t("intake.material")),
  });

  const openRecord = async (record: { title: string; publicId: string }) => {
    setOpenFailed(false);
    try {
      await data.open(record);
    } catch {
      setOpenFailed(true);
    }
  };

  const save = async (value: CreationDraft) => {
    const result = await mutation.mutateAsync(value);
    if (result.status !== "ok") {
      return t(creationError(result));
    }

    // A committed creation is successful even if refreshing the list fails.
    const record = { title: value.title.trim(), publicId: result.publicId };
    setCreated(record);
    setCreation(key, undefined);
    setOpen(false);
    void refresh("saved");
    await openRecord(record);

    return null;
  };

  const changeOpen = (next: boolean) => {
    if (!next && draft && !hasInput(draft)) {
      setCreation(key, undefined);
    }
    setOpen(next);
  };

  return {
    draft,
    ready,
    target,
    pdfUpload: data.pdfUpload,
    open,
    created,
    refreshError,
    openFailed,
    saving: mutation.isPending,
    resumable: Boolean(draft && hasInput(draft)),
    changeOpen,
    refresh: () => refresh(refreshError ?? "saved"),
    openCreated: () => (created ? openRecord(created) : Promise.resolve()),
    save,
    openEditor: () => setOpen(true),
    update: (value: CreationDraft) => setCreation(key, value),
    close: () => changeOpen(false),
    discard: () => {
      setCreation(key, undefined);
      setOpen(false);
    },
  };
};

const creationError = (
  result: Exclude<Awaited<ReturnType<CreationData["create"]>>, { status: "ok" }>,
) => {
  if (result.status === "not_found" || result.status === "signed_out") {
    return "preparation.accessLost";
  }
  if ("error" in result && result.error === "request_total_too_large") {
    return "intake.requestTotalTooLarge";
  }
  if ("error" in result && result.error === "round_ended") {
    return "creation.roundEnded";
  }
  if ("error" in result && result.error === "round_deleted") {
    return "preparation.alreadyDeleted";
  }
  if ("error" in result && result.error === "application_deleted") {
    return "intake.deleted";
  }

  return "creation.saveError";
};
