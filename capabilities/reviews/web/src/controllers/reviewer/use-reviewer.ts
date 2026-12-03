import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

import { sameDraftValue } from "@merit/drafts";
import { decodeMoney, toDecimal, type MoneyData } from "@merit/money";
import {
  saveReviewerDraftSchema,
  type ReviewerPage,
  type ReviewerSummary,
} from "@merit/reviews/api";
import {
  assessmentAmountEntrySchema,
  isInvitationExpired,
  reviewerSubmissionProblems,
} from "@merit/reviews/domain";

import type { ReviewerData } from "../../contracts/reviewer";

type Draft = NonNullable<ReviewerPage["draft"]>["content"];

type ApplyAssignment = (current: ReviewerPage) => void;

type SaveCommand = Parameters<ReviewerData["save"]>[0];

type SubmitCommand = Parameters<ReviewerData["submit"]>[0];

type ResponseCommand = Parameters<ReviewerData["respond"]>[0];

const matchesSubmittedAmount = (text: string | null, amount: MoneyData | null) => {
  const parsed = assessmentAmountEntrySchema.safeParse(text);
  return parsed.success && parsed.data?.minorUnits === amount?.minorUnits;
};

/** Whether the working draft departs from the latest submitted assessment. */
const differsFromSubmitted = (page: ReviewerPage, content: Draft | undefined) => {
  const submitted = page.assessment?.versions.at(-1)?.content;
  return Boolean(
    submitted &&
    content &&
    (content.note ||
      content.reasoning !== submitted.reasoning ||
      content.position !== submitted.position ||
      !matchesSubmittedAmount(content.amount, submitted.amount) ||
      !sameDraftValue(content.observations, submitted.observations)),
  );
};

/** The submitted content as a draft with no amendment note. */
const submittedDraft = (page: ReviewerPage): Draft | undefined => {
  const submitted = page.assessment?.versions.at(-1)?.content;
  return (
    submitted && {
      position: submitted.position,
      amount: submitted.amount && toDecimal(decodeMoney(submitted.amount)),
      reasoning: submitted.reasoning,
      observations: submitted.observations,
      note: "",
    }
  );
};

/** Local submission checks and whether the amendment editor is open. */
const useSubmissionWork = (
  page: ReviewerPage,
  draft: Draft | undefined,
  latestDraft: RefObject<Draft | undefined>,
  update: (value: Draft | undefined) => void,
  session?: ReviewerSession,
) => {
  // Returning to the page opens the reading view; unfinished amendments are resumed explicitly.
  const [amending, setAmending] = useState(session?.amending ?? false);
  const [attempted, setAttempted] = useState(session?.attempted ?? false);
  const amendment = Boolean(page.assessment);

  const leaveAmendment = () => {
    setAttempted(false);
    setAmending(false);
  };

  return {
    amending,
    setAmending,
    problems: attempted && draft ? reviewerSubmissionProblems(draft, amendment) : [],
    amendmentDraft: differsFromSubmitted(page, draft),
    /** Whether the latest draft can be sent; otherwise its problems appear beside fields. */
    check: () => {
      const current = latestDraft.current;
      const ready = !current || !reviewerSubmissionProblems(current, amendment).length;
      setAttempted(!ready);
      return ready;
    },
    startAmendment: () => setAmending(true),
    closeAmendment: leaveAmendment,
    /** Returns the working draft to the submitted assessment; autosave records it. */
    discardAmendment: () => {
      leaveAmendment();
      update(submittedDraft(page));
    },
  };
};

export type ReviewerErrorKey =
  | "unavailable"
  | "accessLost"
  | "saveConflict"
  | "stale"
  | "expired"
  | "roundEnded"
  | "applicationWithdrawn"
  | "draftInvalid"
  | "submissionInvalid"
  | "submissionSaved"
  | "participationSavedRefreshError";

const participationUnavailable = (assignment: ReviewerSummary, error: ReviewerErrorKey | null) =>
  Boolean(assignment.endedAt) ||
  error === "roundEnded" ||
  error === "accessLost" ||
  error === "applicationWithdrawn";

/**
 * Client session a preview resumes. The loaded assignment does not include an in-progress
 * save, a failed request, or an open amendment.
 */
export type ReviewerSession = {
  busy?: boolean;
  error?: ReviewerErrorKey | null;
  attempted?: boolean;
  amending?: boolean;
  /** Unsaved local draft. The assignment draft remains the last saved copy. */
  draft?: Draft;
  /** The other device's assignment at which autosave paused. */
  conflict?: ReviewerPage | null;
};

const readFailure = (
  status: string,
  previous: ReviewerErrorKey | null,
  fallback: ReviewerErrorKey,
): ReviewerErrorKey => {
  if (status === "signed_out" || status === "not_found" || status === "forbidden") {
    return "accessLost";
  }
  switch (previous) {
    case "accessLost":
    case "roundEnded":
    case "applicationWithdrawn":
    case "participationSavedRefreshError":
      return previous;
    default:
      return fallback;
  }
};

/** Commands exclude other writes and supersede any older assignment read. */
const useAssignment = (initial: ReviewerPage, data: ReviewerData, session?: ReviewerSession) => {
  const [page, setPage] = useState(session?.conflict ?? initial);
  const [conflictState, setConflictState] = useState<"none" | "loading" | "reviewing">(
    session?.conflict ? "reviewing" : "none",
  );
  const [error, setError] = useState<ReviewerErrorKey | null>(session?.error ?? null);
  const [busy, setBusy] = useState(session?.busy ?? false);
  const [needsAssignmentRead, setNeedsAssignmentRead] = useState(false);
  const working = useRef(false);
  const sequence = useRef(0);

  const invalidateRead = () => ++sequence.current;

  const read = async (
    onCurrent: ApplyAssignment,
    fallback: ReviewerErrorKey = "unavailable",
    feedback: ReviewerErrorKey | null = null,
  ) => {
    const id = invalidateRead();
    const result = await data.read().catch(() => ({ status: "unavailable" as const }));
    if (id !== sequence.current) {
      return;
    }
    if (result.status !== "ok") {
      setError((previous) => readFailure(result.status, previous, fallback));
      return;
    }
    setPage(result.value);
    setConflictState((previous) => (previous === "none" ? "none" : "reviewing"));
    setNeedsAssignmentRead(false);
    setError(feedback);
    onCurrent(result.value);
  };

  const command = async <T>(operation: () => Promise<T>) => {
    if (working.current) {
      return null;
    }
    invalidateRead();
    working.current = true;
    setBusy(true);
    setError(null);
    const result = await operation().catch(() => {
      setError("unavailable");
      return null;
    });
    working.current = false;
    setBusy(false);
    return result;
  };

  const readAfterResponse = (confirmed: ReviewerSummary | null, onCurrent: ApplyAssignment) => {
    setNeedsAssignmentRead(true);
    if (confirmed) {
      setPage(pageAfterResponse(page, confirmed));
    }
    return read(
      onCurrent,
      confirmed ? "participationSavedRefreshError" : "unavailable",
      confirmed ? null : "stale",
    );
  };

  return {
    page,
    readAfterResponse,
    error,
    setError,
    busy,
    working,
    command,
    read,
    conflict: conflictState === "reviewing" ? page : null,
    autosavePaused: conflictState !== "none",
    readConflict: (onCurrent: ApplyAssignment) => {
      setConflictState("loading");
      return read(onCurrent);
    },
    clearConflict: () => setConflictState("none"),
    invalidateRead,
    needsAssignmentRead,
  };
};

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

/** A confirmed participation change can revoke access before the follow-up read succeeds. */
const pageAfterResponse = (page: ReviewerPage, assignment: ReviewerSummary): ReviewerPage =>
  assignment.status === "declined" ||
  assignment.status === "conflict" ||
  assignment.status === "cancelled"
    ? {
        assignment,
        material: null,
        criteria: null,
        assessment: null,
        draft: null,
        work: { available: false, reason: "action_unavailable" },
      }
    : { ...page, assignment };

const participationActions = (page: ReviewerPage, error: ReviewerErrorKey | null) => {
  const participationClosed = participationUnavailable(page.assignment, error);
  const canWrite = page.work.available && !participationClosed;

  const allowsResponse = (action: ResponseCommand["action"]) => {
    const { assignment } = page;
    if (
      participationClosed ||
      error === "expired" ||
      (!page.work.available && page.work.reason === "application_withdrawn") ||
      isInvitationExpired(assignment)
    ) {
      return false;
    }
    const invited = assignment.status === "invited";
    if (action === "accept") {
      return invited;
    }
    if (action === "decline") {
      return (
        !assignment.hasSubmitted && (invited || (canWrite && assignment.status === "accepted"))
      );
    }
    return invited || (canWrite && ["accepted", "submitted"].includes(assignment.status));
  };

  return { canWrite, allowsResponse };
};

const commandError = (
  result: Exclude<Awaited<ReturnType<ReviewerData["submit"]>>, { status: "ok" }>,
  operation: "save" | "submit" | "respond" = "save",
): ReviewerErrorKey => {
  if (result.status === "invalid") {
    switch (result.error) {
      case "round_ended":
        return "roundEnded";
      case "application_withdrawn":
        return "applicationWithdrawn";
      default:
        if (result.error === "action_unavailable" && operation === "respond") {
          return "stale";
        }
        return operation === "submit" ? "submissionInvalid" : "unavailable";
    }
  }
  if (result.status === "signed_out" || result.status === "not_found") {
    return "accessLost";
  }
  return operation === "respond" && result.status === "expired" ? "expired" : "unavailable";
};

const useAutosave = (enabled: boolean, draft: Draft | undefined, save: () => Promise<unknown>) => {
  const autosave = useEffectEvent(() => void save());
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const timer = setTimeout(autosave, 700);
    return () => clearTimeout(timer);
  }, [enabled, draft]);
};

const useDraftSafety = (warn: boolean, onDirtyChange?: (dirty: boolean) => void) => {
  useEffect(() => {
    onDirtyChange?.(warn);
  }, [warn, onDirtyChange]);
  useEffect(() => {
    if (!warn) {
      return;
    }

    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };

    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [warn]);
};

const draftSaveCommand = (
  pending: SaveCommand | null,
  assignmentId: string,
  draft: Draft,
  revision: number,
  reviewedRevision?: number,
): SaveCommand => {
  if (
    pending &&
    (reviewedRevision === undefined ||
      (pending.expectedDraftRevision === reviewedRevision && sameDraftValue(pending.draft, draft)))
  ) {
    return pending;
  }
  return {
    assignmentId,
    commandId: crypto.randomUUID(),
    expectedDraftRevision: reviewedRevision ?? revision,
    draft,
  };
};
