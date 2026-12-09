import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import { waitForWithTimers } from "@merit/test-support/ui/timers";

import type { AiReviewData } from "../../contracts/ai-review";
import { aiReviewDataFixture, aiReviewFixture } from "../../testing/ai-review.fixtures";
import { useAiReview } from "./use-ai-review";

const setup = (overrides: Partial<AiReviewData> = {}) => {
  const data = aiReviewDataFixture({
    run: vi.fn<AiReviewData["run"]>().mockResolvedValue({
      status: "ok",
      run: { runId: "run", state: "saved", review: aiReviewFixture() },
    }),
    refresh: vi.fn<AiReviewData["refresh"]>().mockResolvedValue(undefined),
    ...overrides,
  });
  return { data, ...renderHook(() => useAiReview(data)) };
};

/**
 * A page whose run answers `first` once, then saves. Its refresh completes and the page then reads
 * as `reloaded`; by default the page does not change.
 */
const setupPage = (
  first: Awaited<ReturnType<AiReviewData["run"]>>,
  {
    reloaded,
    ...overrides
  }: Partial<AiReviewData> & { reloaded?: AiReviewData["availability"] } = {},
) => {
  const page = aiReviewDataFixture({
    run: vi
      .fn<AiReviewData["run"]>()
      .mockResolvedValueOnce(first)
      .mockResolvedValue({
        status: "ok",
        run: { runId: "run", state: "saved", review: aiReviewFixture() },
      }),
    refresh: vi.fn<AiReviewData["refresh"]>(async () => {
      if (reloaded) {
        rendered.rerender({ page: { ...page, availability: reloaded } });
      }
    }),
    ...overrides,
  });
  const rendered = renderHook(({ page: current }: { page: AiReviewData }) => useAiReview(current), {
    initialProps: { page },
  });
  return { ...rendered, page };
};

it("runs once at a time and refreshes the page after a saved review", async () => {
  let finish!: (result: Awaited<ReturnType<AiReviewData["run"]>>) => void;
  const run = vi.fn<AiReviewData["run"]>().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { result, data } = setup({ run });

  act(() => void result.current?.run());
  act(() => void result.current?.run());
  await waitFor(() => expect(result.current?.running).toBe(true));
  expect(run).toHaveBeenCalledOnce();

  await act(async () =>
    finish({ status: "ok", run: { runId: "run", state: "saved", review: aiReviewFixture() } }),
  );
  await waitFor(() => expect(result.current?.running).toBe(false));
  expect(data.refresh).toHaveBeenCalledOnce();
  expect(result.current?.saved).toBe(1);
  expect(result.current?.failure).toBeNull();
});

it("refreshes stale material before allowing another explicitly requested run", async () => {
  const { page, result } = setupPage({ status: "conflict" });
  let finishEarlierRead!: () => void;
  vi.mocked(page.refresh)
    .mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishEarlierRead = resolve;
      }),
    )
    .mockRejectedValueOnce(new Error("Offline"));
  let earlierRead!: Promise<void>;
  act(() => {
    earlierRead = result.current!.refresh();
  });
  await act(() => result.current!.run());
  await act(async () => {
    finishEarlierRead();
    await earlierRead;
  });
  expect(result.current!.awaitingCurrent).toBe(true);
  await act(() => result.current!.run());
  await act(() => result.current!.refresh());
  expect(result.current!.awaitingCurrent).toBe(false);
  expect(page.run).toHaveBeenCalledOnce();
  await act(() => result.current!.run());
  expect(page.run).toHaveBeenCalledTimes(2);
});

it("reports a failed run without counting a save", async () => {
  const { result, data } = setup({
    run: vi.fn().mockResolvedValue({ status: "ok", run: { runId: "run", state: "failed" } }),
  });

  await act(() => result.current!.run());

  expect(result.current?.failure).toEqual({ kind: "failed" });
  expect(result.current?.saved).toBe(0);
  expect(data.refresh).toHaveBeenCalledOnce();
});

it("clears the failure when the run is tried again", async () => {
  const run = vi
    .fn<AiReviewData["run"]>()
    .mockResolvedValueOnce({ status: "ok", run: { runId: "run", state: "failed" } })
    .mockResolvedValue({
      status: "ok",
      run: { runId: "run", state: "saved", review: aiReviewFixture() },
    });
  const { result } = setup({ run });

  await act(() => result.current!.run());
  await act(() => result.current!.run());

  expect(run).toHaveBeenCalledTimes(2);
  expect(result.current?.failure).toBeNull();
  expect(result.current?.saved).toBe(1);
});

const refused = { status: "not_available", availability: "consent_required" } as const;

it("shows the reason a run was refused at save time and reloads the page", async () => {
  const { result, page } = setupPage(refused, { reloaded: "consent_required" });

  await act(() => result.current!.run());

  // The reloaded page now says the same, so the reason stands on its own.
  expect(result.current?.refusal).toMatchObject({ availability: "consent_required" });
  expect(result.current?.failure).toBeNull();
  // The reason ends the offer, so a further call cannot run.
  await act(() => result.current!.run());
  expect(page.run).toHaveBeenCalledOnce();
  expect(page.refresh).toHaveBeenCalledOnce();
});

it("holds the save-time reason until the page has been read again", async () => {
  let finish!: () => void;
  const refresh = vi.fn<AiReviewData["refresh"]>().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { result } = setupPage(refused, { refresh });

  act(() => void result.current?.run());
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(result.current?.refusal).toMatchObject({ availability: "consent_required" });
  expect(result.current?.failure).toEqual({
    kind: "not_available",
    refusal: { availability: "consent_required" },
  });

  await act(async () => finish());

  // The page read says it is available again, with the same reviews as before.
  expect(result.current?.refusal).toBeNull();
  expect(result.current?.failure).toBeNull();
});

it("offers the run again when the page read after a refusal is unchanged", async () => {
  const { result, page } = setupPage(refused);

  await act(() => result.current!.run());

  expect(result.current?.refusal).toBeNull();
  await act(() => result.current!.run());
  expect(page.run).toHaveBeenCalledTimes(2);
});

it("keeps too_large until the page is read again", async () => {
  const { result, page } = setupPage({ status: "not_available", availability: "too_large" });

  await act(() => result.current!.run());

  expect(result.current?.refusal).toEqual({ availability: "too_large" });
  expect(page.refresh).not.toHaveBeenCalled();

  await act(() => result.current!.refresh());

  expect(result.current?.refusal).toBeNull();
  expect(page.refresh).toHaveBeenCalledOnce();
});

it("keeps the shared limit, with when it frees, until the page is read again", async () => {
  const retryAt = "2027-01-19T02:30:00Z";
  const { result, page } = setupPage({
    status: "not_available",
    availability: "rate_limited",
    retryAt,
  });

  await act(() => result.current!.run());

  expect(result.current?.refusal).toEqual({ availability: "rate_limited", retryAt });
  expect(page.refresh).not.toHaveBeenCalled();

  await act(() => result.current!.refresh());

  expect(result.current?.refusal).toBeNull();
  expect(page.refresh).toHaveBeenCalledOnce();
});

it("does not offer a run that the page already refuses", async () => {
  const { result, data } = setup({ availability: "withdrawn" });

  await act(() => result.current!.run());

  expect(result.current?.refusal).toMatchObject({ availability: "withdrawn" });
  expect(data.run).not.toHaveBeenCalled();
});

it.each([
  { name: "a missing application", response: { status: "not_found" } as const, kind: "accessLost" },
  { name: "a signed-out session", response: { status: "signed_out" } as const, kind: "accessLost" },
  {
    name: "an unreachable server",
    response: { status: "unavailable" } as const,
    kind: "unconfirmed",
  },
])("explains $name without claiming that nothing was saved", async ({ response, kind }) => {
  const { result } = setup({ run: vi.fn().mockResolvedValue(response) });

  await act(() => result.current!.run());

  expect(result.current?.failure).toEqual({ kind });
});

it("treats a thrown request as unconfirmed", async () => {
  const { result } = setup({ run: vi.fn().mockRejectedValue(new Error("Network")) });

  await act(() => result.current!.run());

  expect(result.current?.failure).toEqual({ kind: "unconfirmed" });
  expect(result.current?.running).toBe(false);
});

it("keeps the saved result when only the refresh fails and retries just the refresh", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const refresh = vi.fn<AiReviewData["refresh"]>().mockRejectedValue(new Error("Offline"));
    const { result, data } = setup({
      refresh,
      latestReviewOutcome: { runId: crypto.randomUUID(), state: "failed" },
    });
    expect(result.current?.failure).toEqual({ kind: "failed" });

    await act(() => result.current!.run());
    await waitForWithTimers(() => expect(result.current?.refreshError).toBe("saved"));
    expect(result.current?.failure).toBeNull();
    expect(result.current?.saved).toBe(1);

    refresh.mockClear().mockResolvedValue(undefined);
    await act(() => result.current!.refresh());

    expect(result.current?.refreshError).toBeNull();
    expect(refresh).toHaveBeenCalledOnce();
    expect(data.run).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("has no work without data", () => {
  const { result } = renderHook(() => useAiReview(null));

  expect(result.current).toBeNull();
});

it("retries only the uncertain submission with its original identity", async () => {
  const run = vi
    .fn<AiReviewData["run"]>()
    .mockResolvedValueOnce({ status: "unavailable" })
    .mockImplementation(async (runId) => ({ status: "ok", run: { runId, state: "failed" } }));
  const { result } = setup({ run });
  await act(() => result.current!.run());
  await act(() => result.current!.refresh());
  expect(result.current?.failure).toEqual({ kind: "unconfirmed" });
  await act(() => result.current!.retry!());
  await act(() => result.current!.run());
  const ids = run.mock.calls.map(([id]) => id);
  expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[0]);
});

it("reads the exact late save on refresh and starts a new review on Run again", async () => {
  const run = vi.fn<AiReviewData["run"]>().mockResolvedValue({ status: "unavailable" });
  const read = vi.fn<AiReviewData["read"]>().mockImplementation(async (runId) => ({
    status: "ok",
    run: { runId, state: "saved", review: aiReviewFixture() },
  }));
  const { result } = setup({ run, read, reviews: [aiReviewFixture()] });
  await act(() => result.current!.run());
  await act(() => result.current!.refresh());
  expect(read).toHaveBeenCalledExactlyOnceWith(run.mock.calls[0]![0]);
  expect(result.current?.failure).toBeNull();
  expect(result.current?.retry).toBeNull();
  await act(() => result.current!.run());
  expect(run.mock.calls[1]![0]).not.toBe(run.mock.calls[0]![0]);
});

it("reattaches on reload, polls the exact run and stops polling after it saves", async () => {
  vi.useFakeTimers();
  try {
    const id = crypto.randomUUID();
    const read = vi.fn<AiReviewData["read"]>().mockResolvedValue({
      status: "ok",
      run: { runId: id, state: "saved", review: aiReviewFixture() },
    });
    const { result, data } = setup({ read, activeRuns: [{ runId: id, state: "running" }] });
    expect(result.current?.running).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(result.current?.saved).toBe(1);
    expect(result.current?.running).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(read).toHaveBeenCalledExactlyOnceWith(id);
    expect(data.run).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("follows a lost submission once the page lists its accepted run as running", async () => {
  const { page, result, rerender } = setupPage({ status: "unavailable" });
  await act(() => result.current!.run());
  const [runId] = vi.mocked(page.run).mock.calls[0]!;

  rerender({
    page: {
      ...page,
      activeRuns: [
        { runId: crypto.randomUUID(), state: "queued" },
        { runId, state: "running" },
      ],
    },
  });

  expect(result.current).toMatchObject({
    running: true,
    activeState: "running",
    retry: null,
  });
  expect(result.current?.cancel).toBeTypeOf("function");
  await act(() => result.current!.run());
  expect(page.run).toHaveBeenCalledOnce();
});

it("cancels the observed run and moves to the next active run", async () => {
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const cancel = vi.fn<AiReviewData["cancel"]>().mockImplementation(async (runId) => ({
    status: "ok",
    run: { runId, state: "cancelled" },
  }));
  const { result } = setup({
    activeRuns: [
      { runId: first, state: "running" },
      { runId: second, state: "queued" },
    ],
    cancel,
  });
  expect(result.current?.otherRuns).toBe(1);
  await act(() => result.current!.cancel!());
  expect(result.current?.activeState).toBe("queued");
  await act(() => result.current!.cancel!());
  expect(cancel.mock.calls.map(([id]) => id)).toEqual([first, second]);
  expect(result.current?.running).toBe(false);
  expect(result.current?.cancelled).toBe(true);
});

it("reports an interrupted provider outcome without retrying it", async () => {
  const run = vi.fn<AiReviewData["run"]>().mockImplementation(async (runId) => ({
    status: "ok",
    run: { runId, state: "unconfirmed" },
  }));
  const { result } = setup({ run });
  await act(() => result.current!.run());
  expect(result.current?.failure).toEqual({ kind: "interrupted" });
  expect(result.current?.retry).toBeNull();
  expect(run).toHaveBeenCalledOnce();
});

it("shows a worker interruption discovered on reopening and submits a fresh ID", async () => {
  const previous = crypto.randomUUID();
  const { result, data } = setup({
    latestReviewOutcome: { runId: previous, state: "unconfirmed" },
  });
  expect(result.current?.failure).toEqual({ kind: "interrupted" });
  await act(async () => result.current?.run());
  expect(data.run).toHaveBeenCalledOnce();
  expect(data.run).not.toHaveBeenCalledWith(previous);
});
