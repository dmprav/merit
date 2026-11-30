import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";

import { roundView } from "@merit/grantmaking/api";
import type { RoundClosureSummary } from "@merit/grantmaking/api";
import { makeRound } from "@merit/grantmaking/testing/fixtures";
import { Toasts } from "@merit/ui/toast";

import type { RoundClosureData } from "../../contracts/pages";
import { GrantmakingMessagesProvider } from "../../messages";
import { FundingRoundPreview as FundingRoundView } from "../../testing/application-list-preview";

const settled: RoundClosureSummary = {
  token: "settled",
  endedAt: null,
  funded: 1,
  committed: { minorUnits: "200000", currency: "EUR" },
  declined: 0,
  outstandingReviews: 0,
  unresolved: [],
};

describe("round closure refresh recovery", () => {
  it("offers a Refresh that repeats only the read when the round ended but its refresh failed", async () => {
    const user = userEvent.setup();
    const end = vi.fn<RoundClosureData["end"]>().mockResolvedValue({ status: "ok" });
    const refresh = vi
      .fn<RoundClosureData["refresh"]>()
      .mockRejectedValue(new Error("Refresh failed"));
    render(
      <>
        <Toasts />
        <FundingRoundView
          round={roundView(makeRound())}
          closure={{
            read: vi
              .fn<RoundClosureData["read"]>()
              .mockResolvedValue({ status: "ok", summary: settled }),
            end,
            confirmConditions: vi.fn<RoundClosureData["confirmConditions"]>(),
            refresh,
          }}
        />
      </>,
      { wrapper: GrantmakingMessagesProvider },
    );

    await user.click(screen.getByRole("button", { name: "End round" }));
    await user.click(await screen.findByRole("button", { name: "End round permanently" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    // Like every other saved-then-refresh workflow (useWorkflowRefresh), recovery is an action, not "reload the page".
    const retry = await screen.findByRole("button", { name: /refresh/i }, { timeout: 6000 });
    const reads = refresh.mock.calls.length;
    await user.click(retry);
    await waitFor(() => expect(refresh.mock.calls.length).toBeGreaterThan(reads));
    expect(end).toHaveBeenCalledTimes(1);
  }, 15_000);
});
