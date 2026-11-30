import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";

import type { PreparationData, PreparationRound } from "../../contracts/preparation";
import { DraftContext } from "../../controllers/preparation/drafts";
import { preparationDraft } from "../../controllers/preparation/preparation-state";
import { makePreparationRound } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { RoundPreparation } from "./preparation-content";

const round = makePreparationRound({ title: "Saved round", purpose: "Saved purpose" });
const unfinished = {
  ...preparationDraft("purpose", round, 2),
  value: { purpose: "Unfinished purpose" },
};

const data: PreparationData = {
  draftKey: "round",
  state: { revision: 2, budgetHistory: [], managers: [] },
  save: vi.fn().mockResolvedValue({ status: "invalid", error: "round_ended" }),
  delete: vi.fn().mockResolvedValue({ status: "ok" }),
  refresh: vi.fn().mockResolvedValue(undefined),
  refreshCurrent: vi.fn().mockResolvedValue(undefined),
};

// FundingRoundView passes readOnly once the refreshed round carries endedAt.
const page = (current: PreparationRound) => (
  <QueryClientProvider client={createQueryClient()}>
    <GrantmakingMessagesProvider>
      <DraftContext
        value={{ ready: true, drafts: { "round/purpose": unfinished }, setDraft: vi.fn() }}
      >
        <RoundPreparation
          round={current}
          session={{ data, onDeleted: vi.fn() }}
          readOnly={Boolean(current.endedAt)}
        >
          {(content) => (
            <>
              {content.feedback}
              {content.overview}
            </>
          )}
        </RoundPreparation>
      </DraftContext>
    </GrantmakingMessagesProvider>
  </QueryClientProvider>
);

it("keeps unsaved round writing reachable after another manager ends the round", async () => {
  const user = userEvent.setup();
  const view = render(page(round));
  await user.click(screen.getByRole("button", { name: "Continue editing purpose" }));
  expect(screen.getByRole("textbox", { name: "Purpose" })).toHaveValue("Unfinished purpose");

  // Another manager ends the round; the refreshed page reads it as ended.
  view.rerender(page({ ...round, endedAt: "2027-02-01T10:00:00.000Z" }));

  // The person's writing must not silently disappear: it stays visible to copy or discard.
  expect(screen.getByText(/Unfinished purpose/)).toBeVisible();
});
