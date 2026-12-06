import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import type { RoundClosureSummary } from "@merit/grantmaking/api";
import { createQueryClient } from "@merit/query";

import { grantWorkQueryKey } from "../../../shared/grant-work-query-key";
import { useEndedRoundClosure } from "./round-closure-data";
import { readRoundClosure } from "./server/round-closure.functions";

vi.mock("./server/round-closure.functions", () => ({ readRoundClosure: vi.fn() }));

const summary: RoundClosureSummary = {
  token: "ended",
  endedAt: "2026-07-08T15:00:00.000Z",
  endedBy: "Dana Reed",
  funded: 2,
  committed: { minorUnits: "2600000", currency: "EUR" },
  declined: 1,
  outstandingReviews: 0,
  conditionsConfirmed: [],
  unresolved: [],
};

const setup = (ended = true) => {
  const client = createQueryClient();

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  const view = renderHook(({ ended }) => useEndedRoundClosure("alder", "k7m2p9x4n6rt", ended), {
    wrapper,
    initialProps: { ended },
  });
  return Object.assign(view, { client });
};

it("reads an ended round's summary once, however often the round view is rebuilt", async () => {
  vi.mocked(readRoundClosure).mockReset().mockResolvedValue({ status: "ok", summary });
  const view = setup();

  expect(view.result.current).toEqual({ state: "loading" });
  await waitFor(() => expect(view.result.current).toEqual({ state: "ok", summary }));
  view.rerender({ ended: true });
  view.rerender({ ended: true });

  expect(view.result.current).toEqual({ state: "ok", summary });
  expect(readRoundClosure).toHaveBeenCalledOnce();
});

it("keeps the summary visible while a refresh reads it again", async () => {
  vi.mocked(readRoundClosure).mockReset().mockResolvedValueOnce({ status: "ok", summary });
  const view = setup();
  await waitFor(() => expect(view.result.current).toEqual({ state: "ok", summary }));

  vi.mocked(readRoundClosure).mockReturnValueOnce(new Promise(() => {}));
  act(() => void view.client.invalidateQueries({ queryKey: grantWorkQueryKey("alder") }));

  await waitFor(() => expect(readRoundClosure).toHaveBeenCalledTimes(2));
  expect(view.result.current).toEqual({ state: "ok", summary });
});

it("shows the summary of a round that ended while the view stayed open, read once", async () => {
  vi.mocked(readRoundClosure).mockReset().mockResolvedValue({ status: "ok", summary });
  const view = setup(false);
  expect(view.result.current).toBeUndefined();
  expect(readRoundClosure).not.toHaveBeenCalled();

  view.rerender({ ended: true });

  await waitFor(() => expect(view.result.current).toEqual({ state: "ok", summary }));
  expect(readRoundClosure).toHaveBeenCalledOnce();
});

it("shows no section when the read is denied", async () => {
  vi.mocked(readRoundClosure).mockReset().mockResolvedValue({ status: "not_found" });
  const view = setup();

  await waitFor(() => expect(readRoundClosure).toHaveBeenCalledOnce());
  await waitFor(() => expect(view.result.current).toBeUndefined());
});

it("reads again when asked after a failure", async () => {
  vi.mocked(readRoundClosure)
    .mockReset()
    .mockResolvedValueOnce({ status: "unavailable" })
    .mockResolvedValueOnce({ status: "ok", summary });
  const view = setup();
  await waitFor(() => expect(view.result.current?.state).toBe("failed"));
  const failed = view.result.current;
  if (failed?.state === "failed") {
    failed.retry();
  }

  await waitFor(() => expect(view.result.current).toEqual({ state: "ok", summary }));
});
