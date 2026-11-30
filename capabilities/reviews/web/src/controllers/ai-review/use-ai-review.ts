import { useRef, useState } from "react";

import { useWorkflowRefresh } from "@merit/query/refresh";
import type { AiReviewAvailability } from "@merit/reviews/domain";

import type { AiReviewData, AiReviewRunResponse } from "../../contracts/ai-review";

/** How long to keep asking about a run that is already in progress. The lease lasts 150 seconds. */
const inProgressForMs = 160_000;

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Why the last run saved nothing. A refused run carries the reason that now applies. */
type AiReviewFailure =
  | { kind: "failed" }
  | { kind: "unconfirmed" }
  | { kind: "accessLost" }
  | { kind: "not_available"; availability: Exclude<AiReviewAvailability, "available"> };

/**
 * What a run that saved nothing, or could not be confirmed, tells the person. The web sends the
 * current material and cannot stop a run, so a conflict or a stop reads as a run that failed.
 */
const failureOf = (result: AiReviewRunResponse): AiReviewFailure | null => {
  switch (result.status) {
    case "ok":
      return null;
    case "failed":
    case "conflict":
    case "stopped":
      return { kind: "failed" };
    case "not_available":
      return { kind: "not_available", availability: result.availability };
    case "not_found":
    case "signed_out":
      return { kind: "accessLost" };
    case "unavailable":
      return { kind: "unconfirmed" };
    case "in_progress":
      return { kind: "failed" };
  }
};

/**
 * Owns running an AI review and reading the saved ones. The run is a single request that can take
 * minutes, so the controller keeps it pending, reports each outcome apart from the refresh that
 * follows a save, and never repeats a committed write when only the refresh is retried.
 */
export const useAiReview = (data: AiReviewData | null | undefined) => {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<AiReviewFailure | null>(null);
  const [saved, setSaved] = useState(0);
  const running = useRef(false);
  // Kept after an outcome that may have saved, so sending it again cannot add a second review.
  const runId = useRef<string | null>(null);
  // The automatic refresh after a limit keeps that outcome. An explicit Refresh may clear it.
  const retainLimit = useRef(true);
  const { refresh, refreshError, refreshing } = useWorkflowRefresh(async () => {
    await data?.refresh();
    // A refusal at save time speaks for the page as it was. Once the page has been read again,
    // whatever it now says replaces it, even when that is the same as before.
    setFailure((current) => {
      if (current?.kind !== "not_available") {
        return current;
      }
      // An automatic reread keeps a workspace limit or an oversized application. An explicit
      // Refresh clears either one, and the page just read decides whether the run can be tried.
      if (
        (current.availability === "too_large" || current.availability === "rate_limited") &&
        retainLimit.current
      ) {
        return current;
      }
      return null;
    });
  });

  if (!data) {
    return null;
  }

  const refused = failure?.kind === "not_available" ? failure.availability : null;
  // A refusal at save time holds until the page is read again; a page that already refuses says why.
  const availability = data.availability === "available" && refused ? refused : data.availability;

  const run = async () => {
    if (running.current || availability !== "available") {
      return;
    }
    running.current = true;
    setPending(true);
    setFailure(null);
    const id = runId.current ?? crypto.randomUUID();
    runId.current = id;
    const started = Date.now();
    let result = await attempt(() => data.run(id));
    while (result.status === "in_progress" && Date.now() - started < inProgressForMs) {
      await wait(1_000);
      if (Date.now() - started >= inProgressForMs) {
        break;
      }
      result = await attempt(() => data.run(id));
    }
    // The server may still be calling the provider. Keep this identity so the next submission
    // continues it instead of starting a second review.
    if (result.status === "in_progress") {
      setFailure({ kind: "unconfirmed" });
    } else {
      if (result.status !== "unavailable") {
        runId.current = null;
      }
      setFailure(failureOf(result));
      if (result.status === "ok") {
        setSaved((value) => value + 1);
      }
      if (result.status === "ok" || result.status === "not_available") {
        retainLimit.current = true;
        await refresh(result.status === "ok" ? "saved" : "read");
      }
    }
    running.current = false;
    setPending(false);
  };

  return {
    reviews: data.reviews,
    availability,
    provider: data.provider,
    pending: pending || refreshing,
    running: pending,
    failure,
    saved,
    refreshError,
    run,
    refresh: async () => {
      retainLimit.current = false;
      await refresh(refreshError ?? "read");
    },
  };
};

/** A request that cannot be confirmed reads the same as an unreachable server. */
const attempt = async (
  run: () => ReturnType<AiReviewData["run"]>,
): Promise<AiReviewRunResponse> => {
  try {
    return await run();
  } catch {
    return { status: "unavailable" };
  }
};
