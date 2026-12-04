import { useRef, useState } from "react";

import { sameDraftValue } from "@merit/drafts";
import { saveReviewerDraftSchema, type ReviewerPage } from "@merit/reviews/api";

import type { ReviewerData } from "../../contracts/reviewer";
import {
  type ReviewerSession,
  useAssignment,
  participationActions,
  type ResponseCommand,
  type Draft,
  commandError,
} from "./use-reviewer-assignment";
import {
  type SaveCommand,
  useSubmissionWork,
  draftSaveCommand,
  useDraftSafety,
  useAutosave,
} from "./use-reviewer-draft";

export type { ReviewerSession } from "./use-reviewer-assignment";

type SubmitCommand = Parameters<ReviewerData["submit"]>[0];

// oxlint-disable-next-line max-lines-per-function -- These actions share one draft, retry receipts, and submission lifecycle.
export const useReviewer = (
  initial: ReviewerPage,
  data: ReviewerData,
  onDirtyChange?: (dirty: boolean) => void,
  session?: ReviewerSession,
) => {
  const assignment = useAssignment(initial, data, session);
  const { page, error, busy, setError, working, needsAssignmentRead, conflict, autosavePaused } =
    assignment;
  const [saved, setSaved] = useState(initial.draft);
  const [draft, setDraft] = useState(session?.draft ?? saved?.content);
  const latestDraft = useRef(draft);
  const dirty = !sameDraftValue(draft, saved?.content);
  const { canWrite, allowsResponse } = participationActions(page, error);

  const canRespond = (action: ResponseCommand["action"]) =>
    allowsResponse(action) && !(canWrite && autosavePaused && dirty);

  const pendingSave = useRef<SaveCommand | null>(null);
  const pendingResponse = useRef<ResponseCommand | null>(null);
  const [receipt, setReceipt] = useState<SubmitCommand | "confirmed" | null>(null);
  const [submittedVersion, setSubmittedVersion] = useState(0);
  const submissionPending = receipt !== null;

  const update = (value: Draft | undefined) => {
    latestDraft.current = value;
    setDraft(value);
    setError((current) => (current === "draftInvalid" ? null : current));
  };

  const { setAmending, check, ...submission } = useSubmissionWork(
    page,
    draft,
    latestDraft,
    update,
    session,
  );

  // Keep edits made during a read on their original saved revision.
  const adoptDraft = (current: ReviewerPage) => {
    if (latestDraft.current !== draft) {
      return false;
    }
    update(current.draft?.content);
    setSaved(current.draft);
    return true;
  };

  const reviewConflict = (current: ReviewerPage) => {
    if (current.assessment && current.work.available) {
      setAmending(true);
    }
  };

  const readSubmission = () =>
    assignment.read((current) => {
      setSubmittedVersion(current.assessment?.versions.length ?? 0);
      setReceipt(null);
      setAmending(false);
      adoptDraft(current);
    }, "submissionSaved");

  const refresh = async () => {
    if (working.current) {
      return;
    }
    if (receipt === "confirmed") {
      await readSubmission();
      return;
    }

    const read = autosavePaused ? assignment.readConflict : assignment.read;
    await read((current) => {
      pendingResponse.current = null;
      if (autosavePaused) {
        reviewConflict(current);
      } else if (!dirty) {
        adoptDraft(current);
      }
    });
  };

  const alreadySaved = (reviewedRevision?: number) =>
    !dirty && !pendingSave.current && reviewedRevision === undefined;

  const persist = async (reviewedRevision?: number) => {
    if (!draft) {
      return null;
    }
    if (alreadySaved(reviewedRevision)) {
      return saved;
    }
    return sendDraft(draft, saved?.revision ?? 0, reviewedRevision);
  };

  const sendDraft = async (target: Draft, revision: number, reviewedRevision?: number) => {
    const input = draftSaveCommand(
      pendingSave.current,
      page.assignment.id,
      target,
      revision,
      reviewedRevision,
    );
    if (!saveReviewerDraftSchema.safeParse(input).success) {
      setError("draftInvalid");
      return null;
    }
    pendingSave.current = input;
    const result = await data.save(input);
    if (result.status !== "unavailable") {
      pendingSave.current = null;
    }
    if (result.status === "conflict") {
      await assignment.readConflict(reviewConflict);
      return null;
    }
    if (result.status !== "ok") {
      if (result.status === "invalid" && result.error === "invalid_input") {
        setError(sameDraftValue(input.draft, latestDraft.current) ? "draftInvalid" : null);
      } else {
        setError(commandError(result));
      }
      return null;
    }
    const savedDraft = { revision: result.value.revision, content: input.draft };
    setSaved(savedDraft);
    assignment.clearConflict();
    return savedDraft;
  };

  const writable = canWrite && !needsAssignmentRead;

  const save = async (reviewedRevision?: number) => {
    if (
      !draft ||
      !writable ||
      working.current ||
      (autosavePaused && reviewedRevision === undefined)
    ) {
      return null;
    }
    if (alreadySaved(reviewedRevision)) {
      return saved;
    }
    return assignment.command(() => persist(reviewedRevision));
  };

  const saveCurrentDraft = async () => {
    const replaying = pendingSave.current !== null;
    let snapshot = await persist();
    const latest = latestDraft.current;
    if (replaying && snapshot && latest && !sameDraftValue(snapshot.content, latest)) {
      // A replayed unconfirmed save carries older writing; save the editor's current writing on top of it.
      snapshot = await sendDraft(latest, snapshot.revision);
    }
    return snapshot && sameDraftValue(snapshot.content, latestDraft.current) ? snapshot : null;
  };

  useDraftSafety(dirty || submissionPending, onDirtyChange);
  useAutosave(
    dirty && writable && !busy && !error && !autosavePaused && !submissionPending,
    draft,
    save,
  );

  const respond = async (action: ResponseCommand["action"], note: string) => {
    if (needsAssignmentRead) {
      await refresh();
      return false;
    }
    if (!canRespond(action) || working.current) {
      return false;
    }
    const pending = pendingResponse.current;
    if (pending && (pending.action !== action || pending.note !== note)) {
      setError("stale");
      return false;
    }
    const committed = await assignment.command(async () => {
      if (dirty && canWrite && !(await saveCurrentDraft())) {
        return false;
      }
      const input = pending ?? {
        assignmentId: page.assignment.id,
        commandId: crypto.randomUUID(),
        expectedRevision: page.assignment.revision,
        action,
        note,
      };
      pendingResponse.current = input;
      const result = await data.respond(input);
      if (result.status !== "unavailable") {
        pendingResponse.current = null;
      }
      if (result.status !== "ok" && result.status !== "conflict") {
        setError(commandError(result, "respond"));
        return false;
      }
      const confirmed = result.status === "ok";
      await assignment.readAfterResponse(confirmed ? result.value : null, (current) => {
        if (!autosavePaused && (!dirty || canWrite)) {
          adoptDraft(current);
        }
      });
      return confirmed;
    });
    return committed === true;
  };

  const submitReview = async () => {
    if (needsAssignmentRead || receipt === "confirmed") {
      await refresh();
      return;
    }
    if (!canWrite || autosavePaused) {
      return;
    }
    await assignment.command(async () => {
      let input = receipt;
      if (!input) {
        const snapshot = await saveCurrentDraft();
        if (!snapshot) {
          return;
        }
        input = {
          assignmentId: page.assignment.id,
          commandId: crypto.randomUUID(),
          expectedDraftRevision: snapshot.revision,
        };
        setReceipt(input);
      }
      const result = await data.submit(input);
      if (result.status === "ok") {
        setReceipt("confirmed");
        await readSubmission();
      } else if (result.status === "conflict") {
        setReceipt(null);
        setError("saveConflict");
        await assignment.readConflict(reviewConflict);
      } else {
        if (result.status !== "unavailable") {
          setReceipt(null);
        }
        setError(commandError(result, "submit"));
      }
    });
  };

  const restoreSavedDraft = async () => {
    if (working.current || needsAssignmentRead || !canWrite || !conflict?.draft) {
      return;
    }
    await assignment.read((current) => {
      if (
        current.draft &&
        current.work.available &&
        !current.assignment.endedAt &&
        adoptDraft(current)
      ) {
        pendingSave.current = null;
        assignment.clearConflict();
      }
    });
  };

  const discardRetainedDraft = () => {
    if (!canWrite && !working.current) {
      assignment.invalidateRead();
      update(saved?.content);
      assignment.clearConflict();
      pendingSave.current = null;
    }
  };

  const submit = async () => {
    if (!submissionPending && !check()) {
      return "invalid" as const;
    }
    await submitReview();
    return "sent" as const;
  };

  return {
    page,
    draft,
    dirty,
    busy,
    error,
    conflict,
    canWrite,
    submissionPending,
    submittedVersion,
    update,
    save,
    refresh,
    canRespond,
    respond,
    submit,
    autosavePaused,
    restoreSavedDraft,
    discardRetainedDraft,
    needsAssignmentRead,
    saveMyDraft: () => conflict?.draft && save(conflict.draft.revision),
    ...submission,
  };
};
