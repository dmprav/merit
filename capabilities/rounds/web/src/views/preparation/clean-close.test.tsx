import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { readDraftStorage } from "@merit/drafts/testing";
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

const round = makePreparationRound({
  title: "Community grants",
  purpose: "Support local activities.",
  meetingDate: "2027-04-15",
  budget: fromMinorUnits(6000000n),
  manager: "",
});

const scope = "clean-close-scout";
const key = "alder/k7m2p9x4n6rt/purpose";

const RoundDrafts = ({ children }: { children: ReactNode }) => {
  const drafts = usePreparationDraftStore(scope);
  return <DraftContext value={drafts.value}>{children}</DraftContext>;
};

const renderPreparation = (current: typeof round, revision: number) => {
  const client = createQueryClient();
  const data = createPreparationData(
    client,
    {
      workspaceSlug: "alder",
      publicId: "k7m2p9x4n6rt",
      state: { revision, managers: [], budgetHistory: [] },
    },
    { editRound, deleteRound, round: { queryKey: ["round"] }, grantWorkScope: ["grantWork"] },
  );
  return render(
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <RoundDrafts>
          <RoundPreparation round={current} session={{ data, onDeleted: vi.fn() }}>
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
        </RoundDrafts>
      </GrantmakingMessagesProvider>
    </QueryClientProvider>,
  );
};

it("does not keep an untouched purpose copy that later replaces newer saved content", async () => {
  const user = userEvent.setup();
  const first = renderPreparation(round, 0);
  await waitFor(() => expect(screen.getByRole("button", { name: "More actions" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));
  expect(await screen.findByRole("textbox", { name: "Purpose" })).toHaveValue(round.purpose);
  // Close without editing anything.
  await user.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Purpose" })).not.toBeInTheDocument(),
  );
  // Give the store time to commit whatever it keeps.
  await new Promise((resolve) => setTimeout(resolve, 200));
  const afterClose = await readDraftStorage(scope, "rounds");
  first.unmount();

  // Elsewhere, the purpose is saved again. The person reloads and opens the editor right away.
  const updated = { ...round, purpose: "Updated elsewhere" };
  renderPreparation(updated, 1);
  await user.click(screen.getByRole("button", { name: "Edit purpose" }));
  const textbox = await screen.findByRole("textbox", { name: "Purpose" });

  // The editor shows the latest saved purpose, not an outdated copy nobody edited.
  expect(textbox).toHaveValue("Updated elsewhere");
  expect(afterClose).not.toHaveProperty(key);
});
