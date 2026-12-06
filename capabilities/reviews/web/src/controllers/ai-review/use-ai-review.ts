import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useWorkflowRefresh } from "@merit/query/refresh";
import type { AiReviewAvailability } from "@merit/reviews/domain";

import type {
  AiReviewData,
  AiReviewRunResponse,
  AiReviewTransport,
} from "../../contracts/ai-review";

/** Why a run is not offered. A shared-limit refusal carries when it frees, so the two cannot drift. */
export type AiReviewRefusal =
  | { availability: Exclude<AiReviewAvailability, "available" | "rate_limited"> }
  | { availability: "rate_limited"; retryAt?: string };

type AiReviewFailure =
  | { kind: "failed" | "unconfirmed" | "interrupted" | "accessLost" }
  | { kind: "sharedLimit"; retryAt: string }
  | { kind: "not_available"; refusal: AiReviewRefusal };

const refusalOf = ({
  availability,
  retryAt,
}: {
  availability: Exclude<AiReviewAvailability, "available">;
  retryAt?: string;
}): AiReviewRefusal =>
  availability === "rate_limited" ? { availability, retryAt } : { availability };

const reloadsPage = (availability: Exclude<AiReviewAvailability, "available">) =>
  availability !== "rate_limited" && availability !== "too_large";

const noteRefusal = async (
  refusal: AiReviewRefusal,
  setFailure: (failure: AiReviewFailure) => void,
  refresh: (reason: "read") => Promise<unknown>,
) => {
  setFailure({ kind: "not_available", refusal });
  if (reloadsPage(refusal.availability)) {
    await refresh("read");
  }
};

const terminalFailure = {
  failed: { kind: "failed" },
  unconfirmed: { kind: "interrupted" },
  cancelled: null,
  saved: null,
} as const;

const settledFailure = (
  state: keyof typeof terminalFailure,
  retryAt?: string,
): AiReviewFailure | null =>
  state === "failed" && retryAt ? { kind: "sharedLimit", retryAt } : terminalFailure[state];

type Attempt = { runId: string; state: "queued" | "running" | "unconfirmed" };

/** Keep an uncertain submission addressable. Losing a response never repeats a provider request. */
const request = async (operation: AiReviewTransport, id: string): Promise<AiReviewRunResponse> => {
  try {
    return await operation(id);
  } catch {
    return { status: "unavailable" };
  }
};

const observation = (
  data: AiReviewData | null | undefined,
  attempt: Attempt | null,
  settled: ReadonlySet<string>,
) => {
  const activeRuns = data?.activeRuns.filter((run) => !settled.has(run.runId)) ?? [];
  const accepted = activeRuns.find((run) => run.runId === attempt?.runId);
  const observed = (attempt?.state === "unconfirmed" ? accepted : null) ?? attempt ?? activeRuns[0];
  const observedId = observed?.runId;
  const confirmed = observed?.state === "queued" || observed?.state === "running";

  const latest = data?.latestReviewOutcome;
  const previous = latest && !observed && !settled.has(latest.runId) ? latest : null;

  return {
    observedId,
    confirmed,
    previous,
    activeState: confirmed ? observed.state : null,
    otherRuns: activeRuns.filter((run) => run.runId !== observedId).length,
    uncertainId: !confirmed && attempt?.state === "unconfirmed" ? attempt.runId : null,
  };
};

const useRunOutcome = (data: AiReviewData | null | undefined) => {
  const [failure, setFailure] = useState<AiReviewFailure | null>(null);
  const [awaitingCurrent, setAwaitingCurrent] = useState(false);
  const [saved, setSaved] = useState(0);
  const [cancelled, setCancelled] = useState(false);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const latestRead = useRef(0);
  const { refresh, refreshError, refreshing } = useWorkflowRefresh(async () => {
    const read = ++latestRead.current;
    await data?.refresh();
    if (read !== latestRead.current) {
      return;
    }
    setAwaitingCurrent(false);
    setFailure((current) => (current?.kind === "not_available" ? null : current));
  });

  const { previous, ...observed } = observation(data, attempt, settled);

  const finish = (runId: string) => {
    setSettled((old) => new Set(old).add(runId));
    setAttempt(null);
  };

  const receive = async (response: AiReviewRunResponse, runId: string) => {
    if (response.status === "unavailable") {
      setFailure({ kind: "unconfirmed" });
      if (!observed.confirmed) {
        setAttempt({ runId, state: "unconfirmed" });
      }
      return;
    }
    if (response.status !== "ok") {
      finish(runId);
      if (response.status === "not_available") {
        await noteRefusal(refusalOf(response), setFailure, refresh);
      } else if (response.status === "conflict") {
        setFailure({ kind: "failed" });
        setAwaitingCurrent(true);
        await refresh("read");
      } else {
        setFailure({ kind: "accessLost" });
      }
      return;
    }
    const { state } = response.run;
    if (state === "queued" || state === "running") {
      setFailure(null);
      setAttempt({ runId, state });
      return;
    }
    finish(runId);
    setFailure(settledFailure(state, state === "failed" ? response.run.retryAt : undefined));
    setCancelled(state === "cancelled");
    if (state === "saved") {
      setSaved((value) => value + 1);
    }
    await refresh(state === "saved" ? "saved" : "read");
  };

  return {
    ...observed,
    receive,
    awaitingCurrent,
    failure: failure ?? (previous && settledFailure(previous.state, previous.retryAt)),
    saved,
    cancelled: cancelled || previous?.state === "cancelled",
    refreshError,
    refresh,
    refreshing,
    clearFeedback: () => {
      const previousId = data?.latestReviewOutcome?.runId;
      if (previousId) {
        setSettled((old) => (old.has(previousId) ? old : new Set(old).add(previousId)));
      }
      setCancelled(false);
      setFailure(null);
    },
    uncertain: () => setFailure({ kind: "unconfirmed" }),
  };
};

// Observe one exact run until it settles, then advance to the next discovered on this page.
// An unmounted page or a newer interaction discards a stale poll without touching the run.
const useRunPolling = (
  observedId: string | undefined,
  read: (id: string, signal: AbortSignal) => Promise<void>,
) => {
  const poll = useEffectEvent(read);
  useEffect(() => {
    if (!observedId) {
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;

    const next = async () => {
      await poll(observedId, controller.signal);
      if (!controller.signal.aborted) {
        schedule();
      }
    };

    const schedule = () => {
      timer = setTimeout(() => void next(), 2000);
    };

    schedule();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [observedId]);
};

const useRunRequests = (
  data: AiReviewData | null | undefined,
  outcome: ReturnType<typeof useRunOutcome>,
) => {
  const { confirmed, observedId, receive, uncertainId } = outcome;
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const generation = useRef(0);
  useRunPolling(confirmed && !busy ? observedId : undefined, async (id, signal) => {
    if (!data || lock.current) {
      return;
    }
    const current = generation.current;
    const result = await request(data.read, id);
    if (!signal.aborted && current === generation.current) {
      await receive(result, id);
    }
  });

  const perform = async (operation: AiReviewTransport, id: string, lookup = false) => {
    if (lock.current) {
      return;
    }
    lock.current = true;
    generation.current++;
    setBusy(true);
    outcome.clearFeedback();
    const result = await request(operation, id);
    // A lost start may still be committing. Retry its ID only on an explicit retry.
    if (lookup && uncertainId === id && result.status === "not_found") {
      outcome.uncertain();
    } else {
      await receive(result, id);
    }
    lock.current = false;
    setBusy(false);
  };

  return { busy, perform };
};

export const useAiReview = (data: AiReviewData | null | undefined) => {
  const outcome = useRunOutcome(data);
  const { busy, perform } = useRunRequests(data, outcome);
  const { confirmed, observedId, failure, uncertainId, refreshError, refresh, refreshing } =
    outcome;
  if (!data) {
    return null;
  }
  // The page's own refusal wins; a refused run only explains an otherwise available page.
  const refusal: AiReviewRefusal | null =
    data.availability !== "available"
      ? refusalOf({ availability: data.availability })
      : failure?.kind === "not_available"
        ? failure.refusal
        : null;
  const availability = refusal?.availability ?? "available";

  return {
    reviews: data.reviews,
    refusal,
    canEnable: availability === "consent_required" && !!data.requestConsent,
    provider: data.provider,
    pending: busy || refreshing,
    awaitingCurrent: outcome.awaitingCurrent,
    running: busy || confirmed,
    activeState: outcome.activeState,
    otherRuns: outcome.otherRuns,
    cancelled: outcome.cancelled,
    failure,
    saved: outcome.saved,
    refreshError,
    run: async () => {
      if (confirmed || outcome.awaitingCurrent) {
        return;
      }

      const start = () => perform(data.run, crypto.randomUUID());

      if (availability === "available") {
        await start();
      } else if (availability === "consent_required") {
        data.requestConsent?.(start);
      }
    },
    retry:
      uncertainId && availability === "available" ? () => perform(data.run, uncertainId) : null,
    cancel: confirmed && observedId ? () => perform(data.cancel, observedId) : null,
    refresh: () =>
      observedId && !outcome.awaitingCurrent
        ? perform(data.read, observedId, true)
        : refresh(refreshError ?? "read"),
  };
};
