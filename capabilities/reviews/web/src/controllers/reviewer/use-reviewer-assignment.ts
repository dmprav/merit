import { useRef, useState } from "react";

import { type ReviewerPage, type ReviewerSummary } from "@merit/reviews/api";
import { isInvitationExpired } from "@merit/reviews/domain";

import type { ReviewerData } from "../../contracts/reviewer";

export type Draft = NonNullable<ReviewerPage["draft"]>["content"];

type ApplyAssignment = (current: ReviewerPage) => void;

export type ResponseCommand = Parameters<ReviewerData["respond"]>[0];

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

type ConflictPhase = "none" | "loading" | "reviewing";

/** Commands exclude other writes and supersede any older assignment read. */
export const useAssignment = (
  initial: ReviewerPage,
  data: ReviewerData,
  session?: ReviewerSession,
) => {
  const [page, setPage] = useState(session?.conflict ?? initial);
  const [phase, setPhase] = useState<ConflictPhase>(session?.conflict ? "reviewing" : "none");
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
    setPhase((previous) => (previous === "none" ? "none" : "reviewing"));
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
    conflict: phase === "reviewing" ? page : null,
    autosavePaused: phase !== "none",
    readConflict: (onCurrent: ApplyAssignment) => {
      setPhase("loading");
      return read(onCurrent);
    },
    clearConflict: () => setPhase("none"),
    invalidateRead,
    needsAssignmentRead,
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

export const participationActions = (page: ReviewerPage, error: ReviewerErrorKey | null) => {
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

export const commandError = (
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
