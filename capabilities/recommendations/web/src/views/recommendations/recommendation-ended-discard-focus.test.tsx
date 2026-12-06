import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import type { RecommendationDraft } from "../../contracts/recommendations";
import { application, roundForRecommendation } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { RecommendationEditor } from "./recommendation-editor";

const EndedRound = () => {
  const [draft, setDraft] = useState<RecommendationDraft | undefined>({
    position: "Fund",
    amount: "24000",
    reasoning: "Unsaved reasoning written before the round ended.",
  });
  return (
    <RecommendationEditor
      application={application}
      round={{
        ...roundForRecommendation(application.managerRecommendation),
        endedAt: "2027-02-01T00:00:00.000Z",
      }}
      draft={draft}
      onDraftChange={setDraft}
      onSave={vi.fn()}
    />
  );
};

it("keeps keyboard focus on the page after discarding a recommendation retained by an ended round", async () => {
  const user = userEvent.setup();
  render(<EndedRound />, { wrapper: GrantmakingMessagesProvider });

  await user.click(screen.getByRole("button", { name: /Recover recommendation draft for/ }));
  await user.click(screen.getByRole("button", { name: "Discard draft" }));

  expect(screen.queryByRole("button", { name: "Copy draft" })).not.toBeInTheDocument();
  // Discarding removes the notice and disables the recover action that focus is restored to,
  // so focus must land on something that remains (as intake #751 and preparation #767 do).
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(document.activeElement).not.toBe(document.body);
});
