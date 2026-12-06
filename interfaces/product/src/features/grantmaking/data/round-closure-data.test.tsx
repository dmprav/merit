import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import type { RoundClosureSummary } from "@merit/grantmaking/api";
import { createQueryClient } from "@merit/query";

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

  return renderHook(({ ended }) => useEndedRoundClosure("alder", "k7m2p9x4n6rt", ended), {
    wrapper,
    initialProps: { ended },
  });
};

it("reads an ended round's summary once, however often the round view is rebuilt", async () => {
  vi.mocked(readRoundClosure).mockResolvedValue({ status: "ok", summary });
  const view = setup();

  expect(view.result.current).toMatchObject({ summary: undefined, failed: false });
  await waitFor(() => expect(view.result.current?.summary).toEqual(summary));
  view.rerender({ ended: true });
  view.rerender({ ended: true });

  expect(view.result.current).toMatchObject({ summary, failed: false });
  expect(readRoundClosure).toHaveBeenCalledOnce();
});

it("reads nothing for an open round, and reads again when asked after a failure", async () => {
  vi.mocked(readRoundClosure).mockReset();
  expect(setup(false).result.current).toBeUndefined();
  expect(readRoundClosure).not.toHaveBeenCalled();

  vi.mocked(readRoundClosure)
    .mockResolvedValueOnce({ status: "unavailable" })
    .mockResolvedValueOnce({ status: "ok", summary });
  const view = setup();
  await waitFor(() => expect(view.result.current?.failed).toBe(true));
  view.result.current?.retry();

  await waitFor(() => expect(view.result.current?.summary).toEqual(summary));
  expect(view.result.current?.failed).toBe(false);
});
