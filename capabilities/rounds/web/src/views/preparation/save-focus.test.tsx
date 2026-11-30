import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { fromMinorUnits } from "@merit/money";
import { createQueryClient } from "@merit/query";

import type { PreparationTransport } from "../../contracts/preparation";
import { DraftContext, usePreparationDraftStore } from "../../controllers/preparation/drafts";
import { createPreparationData } from "../../data/preparation/workspace-data";
import { makePreparationRound } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { RoundPreparation } from "./preparation-content";

const editRound = vi.fn<PreparationTransport["editRound"]>();
const deleteRound = vi.fn<PreparationTransport["deleteRound"]>();
beforeEach(() => {
  editRound.mockReset();
  deleteRound.mockReset();
});

const round = makePreparationRound({
  title: "Community grants",
  purpose: "Support local activities.",
  meetingDate: "2027-04-15",
  budget: fromMinorUnits(6000000n),
  manager: "",
});

const RoundDrafts = ({ children }: { children: ReactNode }) => {
  const drafts = usePreparationDraftStore(undefined);
  return <DraftContext value={drafts.value}>{children}</DraftContext>;
};

it("leaves focus where the person moved it while a section save was pending", async () => {
  const client = createQueryClient();
  const data = createPreparationData(
    client,
    {
      workspaceSlug: "alder",
      publicId: "k7m2p9x4n6rt",
      state: { revision: 0, managers: [], budgetHistory: [] },
    },
    { editRound, deleteRound, round: { queryKey: ["round"] }, grantWorkScope: ["grantWork"] },
  );
  render(
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <RoundDrafts>
          <RoundPreparation round={round} session={{ data, onDeleted: vi.fn() }}>
            {({ title, actions, feedback, overview, properties }) => (
              <>
                {title}
                {actions}
                {feedback}
                {overview}
                {properties}
              </>
            )}
          </RoundPreparation>
          <button type="button">Reference material</button>
        </RoundDrafts>
      </GrantmakingMessagesProvider>
    </QueryClientProvider>,
  );
  let finish!: (value: { status: "ok"; revision: number }) => void;
  editRound.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));
  await user.type(screen.getByRole("textbox", { name: "Purpose" }), " New detail.");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(editRound).toHaveBeenCalled());

  // While the save is pending, the person moves on to material outside the editor.
  const elsewhere = screen.getByRole("button", { name: "Reference material" });
  await user.click(elsewhere);
  expect(elsewhere).toHaveFocus();

  await act(async () => finish({ status: "ok", revision: 1 }));
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Purpose" })).not.toBeInTheDocument(),
  );
  // Let any scheduled focus restoration frame run.
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));

  expect(elsewhere).toHaveFocus();
});
